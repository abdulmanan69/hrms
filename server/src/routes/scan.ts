/**
 * Reading a person's documents to fill their record. Mounted at /api/v1/scan.
 *
 *   POST /scan/file?kind=            one uploaded file → the fields it gives (a new record's form)
 *                                    and the pictures in it that could be the person's photo
 *   POST /scan/candidates/:id        the candidate's stored documents → fields, beside what is on record
 *   POST /scan/employees/:sipId      the same for an employee
 *
 * Nothing is saved here: the form or the profile shows what was read and HR
 * saves it through the usual update, which is audited.
 */
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/client.js';
import { candidateDocuments, candidates, employeeDocuments, employees } from '../db/schema.js';
import { requirePermission } from '../auth/plugin.js';
import { todayISO } from '../lib/dates.js';
import { NotFoundError, ValidationError } from '../lib/errors.js';
import { readUpload, uploadMime, uploadProblem } from '../lib/uploads.js';
import { fieldsFrom, mergeFields, type DocField, type DocFields, type DocKind } from '../services/docFields.js';
import { photoCandidates } from '../services/docPhotos.js';
import { READABLE_HINT, canRead, readDocument, readerBackend } from '../services/docReader.js';

const KIND: Record<string, DocKind> = { cnic: 'cnic', cnic_back: 'cnic', resume: 'resume', other: 'other' };
const LABEL: Record<string, string> = { cnic: 'CNIC front', cnic_back: 'CNIC back', resume: 'Resume', other: 'Other document' };
const FIELDS: DocField[] = ['firstName', 'lastName', 'cnic', 'dateOfBirth', 'gender', 'email', 'phone', 'address1', 'city', 'postalCode'];
/** the newest of each kind is enough, and keeps one scan short */
const MAX_DOCS = 5;
const MAX_PHOTOS = 4;

interface StoredDoc {
  type: string;
  fileName: string;
  storedName: string;
  mimeType: string;
}

async function scanStored(docs: StoredDoc[], current: Partial<Record<DocField, string | null>>) {
  const seen = new Set<string>();
  const picked = docs.filter((d) => KIND[d.type] && !seen.has(d.type) && seen.add(d.type)).slice(0, MAX_DOCS);
  const today = todayISO();
  const read: Array<{ kind: DocKind; label: string; fields: DocFields }> = [];
  const documents: Array<{ label: string; fileName: string; read: boolean; found: number; problem: string | null }> = [];
  const photos: Array<{ image: string; from: string }> = [];
  for (const d of picked) {
    const label = LABEL[d.type];
    try {
      const file = await readUpload(d.storedName);
      if (!file) throw new ValidationError('The file is missing');
      const doc = await readDocument(file.body, file.mimeType);
      const fields = fieldsFrom(doc.text, KIND[d.type], today);
      // a picture inside a resume may be the person's photo; one inside a CNIC scan is not looked for
      if (KIND[d.type] !== 'cnic') for (const image of await photoCandidates(doc.images)) photos.push({ image, from: label });
      read.push({ kind: KIND[d.type], label, fields });
      documents.push({ label, fileName: d.fileName, read: true, found: Object.keys(fields).length, problem: null });
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      documents.push({ label, fileName: d.fileName, read: false, found: 0, problem: err.message });
    }
  }
  const merged = mergeFields(read);
  return {
    engine: readerBackend(),
    documents,
    photos: photos.slice(0, MAX_PHOTOS),
    fields: FIELDS.filter((k) => merged[k]).map((k) => ({ field: k, value: merged[k]!.value, from: merged[k]!.from, current: current[k] ?? null })),
  };
}

export async function scanRoutes(app: FastifyInstance): Promise<void> {
  app.post('/file', { preHandler: requirePermission('recruitment.manage', 'employees.manage') }, async (req) => {
    const { kind, text: asText } = z.object({ kind: z.enum(['cnic', 'resume', 'other']).default('other'), text: z.enum(['1']).optional() }).parse(req.query);
    const file = await req.file();
    if (!file) throw new ValidationError('Attach a file');
    // a phone often sends a Word file with no type: the name's extension then decides
    const mime = uploadMime(file.filename, file.mimetype);
    if (!mime || (!canRead(mime) && mime !== 'application/msword')) {
      file.file.resume();
      throw new ValidationError(READABLE_HINT);
    }
    let input: Buffer;
    try {
      input = await file.toBuffer();
    } catch {
      throw new ValidationError('The file is too large');
    }
    const problem = input.length === 0 ? 'The file is empty' : uploadProblem(input, mime);
    if (problem) throw new ValidationError(problem);
    const { text, images } = await readDocument(input, mime);
    const fields = fieldsFrom(text, kind, todayISO());
    // the raw text, for checking why a document gave nothing; only when asked for
    return { engine: readerBackend(), fields, photos: await photoCandidates(images), ...(asText ? { text } : {}) };
  });

  app.post('/candidates/:id', { preHandler: requirePermission('recruitment.manage') }, async (req) => {
    const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(req.params);
    const [c] = await db.select().from(candidates).where(and(eq(candidates.id, id), isNull(candidates.deletedAt)));
    if (!c) throw new NotFoundError('Candidate not found');
    const docs = await db
      .select()
      .from(candidateDocuments)
      .where(and(eq(candidateDocuments.candidateId, id), isNull(candidateDocuments.deletedAt), inArray(candidateDocuments.type, ['cnic', 'cnic_back', 'resume', 'other'])))
      .orderBy(desc(candidateDocuments.id));
    return scanStored(docs, c);
  });

  app.post('/employees/:sipId', { preHandler: requirePermission('employees.manage') }, async (req) => {
    const { sipId } = z.object({ sipId: z.string().trim().min(1) }).parse(req.params);
    const [e] = await db.select().from(employees).where(eq(employees.sipId, sipId));
    if (!e) throw new NotFoundError(`No employee with SIP ID ${sipId}`);
    const docs = await db
      .select()
      .from(employeeDocuments)
      .where(and(eq(employeeDocuments.sipId, sipId), isNull(employeeDocuments.deletedAt), inArray(employeeDocuments.type, ['cnic', 'resume', 'other'])))
      .orderBy(desc(employeeDocuments.id));
    return scanStored(docs, e);
  });
}
