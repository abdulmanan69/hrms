/**
 * Application links: a public page an applicant opens from a link HR sent,
 * fills in and attaches a CV to. What they send lands in Recruitment as a
 * candidate with an application at "Application received".
 *
 * Public (no sign-in), mounted at /api/v1/public:
 *   GET  /apply/:token      the form to draw
 *   POST /apply/:token      send the form (multipart: `data` JSON + optional `cv` file)
 *
 * Signed-in, mounted at /api/v1/recruitment:
 *   GET/PUT  /apply/form                         the company's form
 *   GET/POST /apply/links, PATCH/DELETE /apply/links/:id
 *   GET      /apply/submissions                  what came in, with what is known about each person
 *   POST     /candidates/:id/documents           attach a CV to a candidate
 *   GET      /candidates/:id/documents/:docId/download
 *   DELETE   /candidates/:id/documents/:docId
 *   GET      /candidates/:id/photo               the candidate's photo
 *   POST     /candidates/:id/photo               set it (a picture file)
 *   DELETE   /candidates/:id/photo
 *
 * The applicant is never told whether they are already on record: the answer
 * to a sent form is always the same thank-you line.
 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, desc, eq, isNotNull, isNull, notInArray, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { config } from '../config.js';
import { db, rootDb, runInCompany, type Tx } from '../db/client.js';
import {
  applications,
  applyLinks,
  candidateDocuments,
  candidates,
  companies,
  departments,
  stageHistory,
  users,
  type ApplicationIntake,
} from '../db/schema.js';
import { requirePermission } from '../auth/plugin.js';
import { notify, writeAudit } from '../lib/audit.js';
import { todayISO } from '../lib/dates.js';
import { AppError, ConflictError, NotFoundError, ValidationError } from '../lib/errors.js';
import { deleteUpload, readUpload, saveUpload, sendUpload, storeBuffer, uploadMime, uploadProblem } from '../lib/uploads.js';
import { storePhotoFrom, uploadedPhoto } from '../services/docPhotos.js';
import {
  ApplyProblems,
  DEFAULT_APPLY_FORM,
  cleanApplyForm,
  normalizeApplyForm,
  publicForm,
  readSubmission,
  type ApplySubmission,
} from '../services/applyForm.js';
import { logoDataUrl, normalizeLogo } from '../services/logo.js';
import { cnicKey, elsewhereLine, phoneKey, recordsElsewhere, recordsHere } from '../services/elsewhere.js';
import { fullName, userIdsWithPermission } from '../services/people.js';
import { CLOSED_STATUSES, candidateCode, optDate } from '../services/recruitment.js';
import { getSetting, setSetting } from '../services/settings.js';

type LinkRow = typeof applyLinks.$inferSelect;
type CandidateRow = typeof candidates.$inferSelect;

const digits = (col: unknown) => sql`regexp_replace(coalesce(${col}, ''), '\\D', '', 'g')`;

/* ------------------------------------------------------------------ */
/* Public                                                              */
/* ------------------------------------------------------------------ */

class LinkClosed extends AppError {
  constructor() {
    super(410, 'This application link is closed. Ask the person who sent it for a new one', 'link_closed');
  }
}

async function openLink(token: string): Promise<{ link: LinkRow; company: string }> {
  if (!/^[A-Za-z0-9_-]{8,40}$/.test(token)) throw new NotFoundError('This application link does not exist');
  const [row] = await rootDb
    .select({ link: applyLinks, company: companies.name, companyStatus: companies.status })
    .from(applyLinks)
    .innerJoin(companies, eq(companies.id, applyLinks.companyId))
    .where(eq(applyLinks.token, token));
  if (!row) throw new NotFoundError('This application link does not exist');
  if (!row.link.active || row.companyStatus !== 'active' || (row.link.expiresOn && row.link.expiresOn < todayISO())) throw new LinkClosed();
  return { link: row.link, company: row.company };
}

/** The candidate this applicant already is: same CNIC, else same phone (unless the CNICs differ). */
async function knownCandidate(tx: Tx, sub: ApplySubmission): Promise<CandidateRow | null> {
  const cnic = cnicKey(sub.cnic);
  if (cnic) {
    const [row] = await tx
      .select()
      .from(candidates)
      .where(and(isNull(candidates.deletedAt), sql`${digits(candidates.cnic)} = ${cnic}`))
      .orderBy(desc(candidates.id))
      .limit(1);
    if (row) return row;
  }
  const phone = phoneKey(sub.phone);
  if (!phone) return null;
  const rows = await tx
    .select()
    .from(candidates)
    .where(
      and(
        isNull(candidates.deletedAt),
        sql`(right(${digits(candidates.phone)}, 10) = ${phone} or right(${digits(candidates.altPhone)}, 10) = ${phone})`,
      ),
    )
    .orderBy(desc(candidates.id))
    .limit(5);
  // a shared phone with a different CNIC is another person
  return rows.find((r) => !cnic || !cnicKey(r.cnic) || cnicKey(r.cnic) === cnic) ?? null;
}

interface Cv {
  buffer: Buffer;
  fileName: string;
  mimeType: string;
}

async function takeSubmission(link: LinkRow, raw: unknown, cv: Cv | null, cvProblem: string | null, ip: string | null) {
  return runInCompany(link.companyId, async (tx) => {
    const form = normalizeApplyForm(await getSetting(tx, 'applyForm'));
    let sub: ApplySubmission;
    try {
      sub = readSubmission(form, raw, { fixedPosition: link.positionApplied, hasCv: !!cv || form.fields.cv === 'hidden' });
    } catch (err) {
      if (err instanceof ApplyProblems && cvProblem) err.details.cv = [cvProblem];
      throw err;
    }
    if (cvProblem) throw new ApplyProblems({ cv: [cvProblem] });
    const position = sub.position!;

    const existing = await knownCandidate(tx, sub);
    let cand: CandidateRow;
    if (existing) {
      // a public form only fills what is empty; it never changes what HR has on record
      const fill: Partial<CandidateRow> = {};
      for (const k of ['email', 'altPhone', 'cnic', 'dateOfBirth', 'gender', 'address1', 'city'] as const) {
        if (!existing[k] && sub[k]) fill[k] = sub[k] as never;
      }
      cand = Object.keys(fill).length ? (await tx.update(candidates).set(fill).where(eq(candidates.id, existing.id)).returning())[0] : existing;
    } else {
      [cand] = await tx
        .insert(candidates)
        .values({
          firstName: sub.firstName,
          lastName: sub.lastName,
          phone: sub.phone,
          email: sub.email,
          altPhone: sub.altPhone,
          cnic: sub.cnic,
          dateOfBirth: sub.dateOfBirth,
          gender: sub.gender,
          address1: sub.address1,
          city: sub.city,
          source: link.source ?? 'Application link',
          createdBy: null,
        })
        .returning();
    }

    const keys = { cnic: cand.cnic ?? sub.cnic, phones: [cand.phone, cand.altPhone, sub.phone, sub.altPhone] };
    const here = await recordsHere(tx, keys);
    const elsewhere = await recordsElsewhere(keys, link.companyId);
    const intake: ApplicationIntake = {
      linkLabel: link.label,
      submittedAt: new Date().toISOString(),
      returning: !!existing,
      coverNote: sub.coverNote,
      answers: sub.answers,
      employeeHere: here.map((r) => ({ sipId: r.sipId, name: r.name, status: r.status, dateOfJoining: r.dateOfJoining, leftOn: r.leftOn })),
      elsewhere: elsewhere.map((r) => ({ company: r.company, status: r.status, dateOfJoining: r.dateOfJoining, leftOn: r.leftOn })),
      ip,
    };

    // the same person sending the form twice for the same job updates the open application
    const [open] = existing
      ? await tx
          .select()
          .from(applications)
          .where(
            and(
              eq(applications.candidateId, cand.id),
              notInArray(applications.status, CLOSED_STATUSES),
              sql`lower(${applications.positionApplied}) = lower(${position})`,
            ),
          )
          .orderBy(desc(applications.id))
          .limit(1)
      : [];
    let application: typeof applications.$inferSelect;
    if (open) {
      [application] = await tx
        .update(applications)
        .set({ intake, applyLinkId: link.id, updatedAt: new Date() })
        .where(eq(applications.id, open.id))
        .returning();
      await tx.insert(stageHistory).values({
        applicationId: open.id,
        fromStage: open.currentStage,
        toStage: open.currentStage,
        note: `Sent the application form again (${link.label})`,
        userId: null,
      });
    } else {
      [application] = await tx
        .insert(applications)
        .values({
          candidateId: cand.id,
          positionApplied: position,
          departmentId: link.departmentId,
          applicationDate: todayISO(),
          ownerRecruiterId: link.ownerRecruiterId,
          applyLinkId: link.id,
          intake,
        })
        .returning();
      await tx.insert(stageHistory).values({
        applicationId: application.id,
        fromStage: null,
        toStage: 'application_received',
        note: `Applied through the link "${link.label}"`,
        userId: null,
      });
    }

    if (cv) {
      const saved = await storeBuffer(tx, cv.buffer, cv.fileName, cv.mimeType);
      await tx.insert(candidateDocuments).values({
        candidateId: cand.id,
        type: 'resume',
        fileName: saved.fileName,
        storedName: saved.storedName,
        mimeType: saved.mimeType,
        sizeBytes: saved.sizeBytes,
        uploadedBy: null,
      });
      // the picture in the CV becomes the candidate's photo when they have none
      const photo = cand.photoStored ? null : await storePhotoFrom(tx, cv.buffer, cv.mimeType);
      if (photo) await tx.update(candidates).set({ photoStored: photo }).where(eq(candidates.id, cand.id));
    }

    const name = fullName(cand);
    await writeAudit(
      tx,
      { userId: null, ip },
      {
        action: open ? 'reapply' : 'apply',
        entity: 'application',
        entityId: application.id,
        summary: `${name} applied for ${position} through the link "${link.label}"`,
        after: { candidateId: cand.id, applicationId: application.id, position, link: link.label, returning: !!existing, cv: !!cv },
      },
    );

    const flags = [
      ...here.map((r) => `${r.status === 'inactive' ? 'former' : 'current'} employee here (SIP ${r.sipId})`),
      ...elsewhere.map((r) => elsewhereLine(r)),
    ];
    const who = await userIdsWithPermission(tx, 'recruitment.manage');
    await notify(tx, [...who, link.ownerRecruiterId], {
      title: flags.length ? `New application, already on record: ${name}` : `New application: ${name}`,
      body: [`${position}, ${link.label}${existing ? ', applied before' : ''}`, ...flags].join('; ').slice(0, 480),
      link: `/recruitment/candidates/${cand.id}`,
    });
    return { thanks: form.thanks };
  });
}

export async function publicApplyRoutes(app: FastifyInstance): Promise<void> {
  const tokenParam = z.object({ token: z.string().max(60) });

  app.get('/apply/:token', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    const { link, company } = await openLink(tokenParam.parse(req.params).token);
    const { form, cities, logo } = await runInCompany(link.companyId, async (tx) => ({
      logo: await logoDataUrl(tx),
      form: normalizeApplyForm(await getSetting(tx, 'applyForm')),
      cities: (await getSetting(tx, 'lists')).cities,
    }));
    // cities only feed suggestions as the applicant types
    return { ...publicForm(form, link, company, config.UPLOAD_MAX_MB, logo), cities: Array.isArray(cities) ? cities : [] };
  });

  app.post(
    '/apply/:token',
    // by address: one person sends a form a few times at most, an office may send several
    { config: { rateLimit: { max: 20, timeWindow: '10 minutes', keyGenerator: (req) => `apply:${req.ip}` } } },
    async (req, reply) => {
      const { link } = await openLink(tokenParam.parse(req.params).token);

      let raw: unknown = req.body;
      let cv: Cv | null = null;
      let cvProblem: string | null = null;
      if (req.isMultipart()) {
        raw = {};
        for await (const part of req.parts()) {
          if (part.type === 'file') {
            if (part.fieldname !== 'cv' || cv || cvProblem) {
              part.file.resume();
              continue;
            }
            let buffer: Buffer | null = null;
            try {
              buffer = await part.toBuffer();
            } catch {
              buffer = null;
            }
            if (!buffer || part.file.truncated) {
              cvProblem = `The file is larger than ${config.UPLOAD_MAX_MB} MB`;
              continue;
            }
            if (buffer.length === 0 && !part.filename) continue; // an empty file input
            const mimeType = uploadMime(part.filename, part.mimetype);
            cvProblem = uploadProblem(buffer, mimeType);
            if (!cvProblem) cv = { buffer, fileName: part.filename.slice(0, 200) || 'cv', mimeType: mimeType! };
          } else if (part.fieldname === 'data') {
            try {
              raw = JSON.parse(String(part.value));
            } catch {
              throw new ValidationError('The form could not be read. Reload the page and try again');
            }
          }
        }
      }

      // a field people never see; only a script fills it. Answer as if it worked.
      const trap = (raw as { website?: unknown } | null)?.website;
      if (typeof trap === 'string' && trap.trim() !== '') {
        req.log.warn({ ip: req.ip, link: link.id }, 'application form: filled by a script, ignored');
        return { ok: true, thanks: DEFAULT_APPLY_FORM.thanks };
      }

      try {
        const done = await takeSubmission(link, raw, cv, cvProblem, req.ip ?? null);
        return reply.status(201).send({ ok: true, thanks: done.thanks });
      } catch (err) {
        if (err instanceof ApplyProblems) {
          return reply.status(400).send({ error: 'validation_error', message: 'Some answers need attention', details: err.details });
        }
        throw err;
      }
    },
  );
}

/* ------------------------------------------------------------------ */
/* Signed-in                                                           */
/* ------------------------------------------------------------------ */

const idParam = z.object({ id: z.coerce.number().int().positive() });
const blank = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);
const optLine = (max: number) => z.preprocess(blank, z.string().trim().max(max).nullable().optional());
const linkFields = {
  label: z.string().trim().min(1, 'Give the link a name').max(80),
  positionApplied: optLine(120),
  departmentId: z.number().int().positive().nullable().optional(),
  source: optLine(80),
  ownerRecruiterId: z.number().int().positive().nullable().optional(),
  expiresOn: optDate,
  active: z.boolean().optional(),
};
const owner = alias(users, 'link_owner');

async function checkLinkRefs(body: { departmentId?: number | null; ownerRecruiterId?: number | null }): Promise<void> {
  if (body.departmentId != null) {
    const [d] = await db.select({ id: departments.id }).from(departments).where(eq(departments.id, body.departmentId));
    if (!d) throw new ValidationError('Department not found');
  }
  if (body.ownerRecruiterId != null) {
    const [u] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, body.ownerRecruiterId), eq(users.status, 'active')));
    if (!u) throw new ValidationError('Pick an active user');
  }
}

async function linkRows(id?: number) {
  const rows = await db
    .select({
      id: applyLinks.id,
      token: applyLinks.token,
      label: applyLinks.label,
      positionApplied: applyLinks.positionApplied,
      departmentId: applyLinks.departmentId,
      departmentName: departments.name,
      source: applyLinks.source,
      ownerRecruiterId: applyLinks.ownerRecruiterId,
      ownerName: owner.name,
      active: applyLinks.active,
      expiresOn: applyLinks.expiresOn,
      createdAt: applyLinks.createdAt,
      submissions: sql<number>`(select count(*)::int from applications a where a.apply_link_id = ${applyLinks.id})`,
      lastSubmissionAt: sql<string | null>`(select max(a.intake->>'submittedAt') from applications a where a.apply_link_id = ${applyLinks.id})`,
    })
    .from(applyLinks)
    .leftJoin(departments, eq(departments.id, applyLinks.departmentId))
    .leftJoin(owner, eq(owner.id, applyLinks.ownerRecruiterId))
    .where(id ? eq(applyLinks.id, id) : undefined)
    .orderBy(desc(applyLinks.active), desc(applyLinks.id));
  const today = todayISO();
  return rows.map((r) => ({
    ...r,
    path: `/apply/${r.token}`,
    /** what an applicant opening it meets right now */
    state: !r.active ? ('closed' as const) : r.expiresOn && r.expiresOn < today ? ('expired' as const) : ('open' as const),
  }));
}

export async function applyAdminRoutes(app: FastifyInstance): Promise<void> {
  const view = { preHandler: requirePermission('recruitment.view') };
  const manage = { preHandler: requirePermission('recruitment.manage') };

  /* ---------------- The company logo ---------------- */

  app.get('/apply/logo', view, async () => ({ logo: await logoDataUrl(db) }));

  app.post('/apply/logo', manage, async (req) => {
    const file = await req.file();
    if (!file) throw new ValidationError('Attach an image');
    let input: Buffer;
    try {
      input = await file.toBuffer();
    } catch {
      throw new ValidationError('The logo is larger than 2 MB. Use a smaller image');
    }
    const png = await normalizeLogo(input, file.mimetype);
    await setSetting(db, 'logo', { png: png.toString('base64') }, req.auth.userId);
    await writeAudit(db, req, { action: 'update', entity: 'settings', entityId: 'logo', summary: 'changed the company logo' });
    return { logo: await logoDataUrl(db) };
  });

  app.delete('/apply/logo', manage, async (req) => {
    await setSetting(db, 'logo', { png: '' }, req.auth.userId);
    await writeAudit(db, req, { action: 'update', entity: 'settings', entityId: 'logo', summary: 'removed the company logo' });
    return { logo: null };
  });

  /* ---------------- The form ---------------- */

  app.get('/apply/form', view, async () => ({
    form: normalizeApplyForm(await getSetting(db, 'applyForm')),
    defaults: DEFAULT_APPLY_FORM,
  }));

  app.put('/apply/form', manage, async (req) => {
    const after = cleanApplyForm(req.body);
    const before = normalizeApplyForm(await getSetting(db, 'applyForm'));
    await setSetting(db, 'applyForm', after, req.auth.userId);
    await writeAudit(db, req, {
      action: 'update',
      entity: 'settings',
      entityId: 'applyForm',
      summary: 'changed the application form',
      before,
      after,
    });
    return { form: after, defaults: DEFAULT_APPLY_FORM };
  });

  /* ---------------- Links ---------------- */

  app.get('/apply/links', view, async () => ({ data: await linkRows() }));

  app.post('/apply/links', manage, async (req, reply) => {
    const body = z.object(linkFields).parse(req.body);
    await checkLinkRefs(body);
    const [row] = await db
      .insert(applyLinks)
      .values({
        token: randomBytes(12).toString('base64url'),
        label: body.label,
        positionApplied: body.positionApplied ?? null,
        departmentId: body.departmentId ?? null,
        source: body.source ?? null,
        ownerRecruiterId: body.ownerRecruiterId === undefined ? req.auth.userId : body.ownerRecruiterId,
        expiresOn: body.expiresOn ?? null,
        active: body.active ?? true,
        createdBy: req.auth.userId,
      })
      .returning();
    await writeAudit(db, req, {
      action: 'create',
      entity: 'apply_link',
      entityId: row.id,
      summary: `made the application link "${row.label}"`,
      after: { label: row.label, positionApplied: row.positionApplied, expiresOn: row.expiresOn },
    });
    return reply.status(201).send((await linkRows(row.id))[0]);
  });

  app.patch('/apply/links/:id', manage, async (req) => {
    const { id } = idParam.parse(req.params);
    const patch = z.object(linkFields).partial().parse(req.body);
    const [before] = await db.select().from(applyLinks).where(eq(applyLinks.id, id));
    if (!before) throw new NotFoundError('Application link not found');
    await checkLinkRefs(patch);
    const [row] = await db.update(applyLinks).set(patch).where(eq(applyLinks.id, id)).returning();
    const turned = patch.active !== undefined && patch.active !== before.active;
    await writeAudit(db, req, {
      action: 'update',
      entity: 'apply_link',
      entityId: id,
      summary: turned ? `${row.active ? 'reopened' : 'closed'} the application link "${row.label}"` : `changed the application link "${row.label}"`,
      before: { label: before.label, positionApplied: before.positionApplied, active: before.active, expiresOn: before.expiresOn },
      after: { label: row.label, positionApplied: row.positionApplied, active: row.active, expiresOn: row.expiresOn },
    });
    return (await linkRows(id))[0];
  });

  app.delete('/apply/links/:id', manage, async (req) => {
    const { id } = idParam.parse(req.params);
    const [link] = await db.select().from(applyLinks).where(eq(applyLinks.id, id));
    if (!link) throw new NotFoundError('Application link not found');
    const [used] = await db.select({ id: applications.id }).from(applications).where(eq(applications.applyLinkId, id)).limit(1);
    if (used) throw new ConflictError('People have applied through this link, so it is kept. Close it instead');
    await db.delete(applyLinks).where(eq(applyLinks.id, id));
    await writeAudit(db, req, {
      action: 'delete',
      entity: 'apply_link',
      entityId: id,
      summary: `deleted the application link "${link.label}"`,
      before: { label: link.label, positionApplied: link.positionApplied },
    });
    return { ok: true };
  });

  /* ---------------- What came in ---------------- */

  app.get('/apply/submissions', view, async (req) => {
    const q = z.object({ linkId: z.coerce.number().int().positive().optional() }).parse(req.query);
    const rows = await db
      .select({
        applicationId: applications.id,
        candidateId: candidates.id,
        firstName: candidates.firstName,
        middleInitial: candidates.middleInitial,
        lastName: candidates.lastName,
        phone: candidates.phone,
        city: candidates.city,
        positionApplied: applications.positionApplied,
        currentStage: applications.currentStage,
        status: applications.status,
        applyLinkId: applications.applyLinkId,
        linkLabel: applyLinks.label,
        intake: applications.intake,
        createdAt: applications.createdAt,
        hasCv: sql<boolean>`exists (select 1 from candidate_documents d where d.candidate_id = ${candidates.id} and d.deleted_at is null)`,
      })
      .from(applications)
      .innerJoin(candidates, eq(candidates.id, applications.candidateId))
      .leftJoin(applyLinks, eq(applyLinks.id, applications.applyLinkId))
      .where(and(isNotNull(applications.applyLinkId), isNull(candidates.deletedAt), q.linkId ? eq(applications.applyLinkId, q.linkId) : undefined))
      .orderBy(desc(sql`coalesce(${applications.intake}->>'submittedAt', ${applications.createdAt}::text)`))
      .limit(200);
    return {
      data: rows.map(({ firstName, middleInitial, lastName, intake, ...r }) => ({
        ...r,
        name: fullName({ firstName, middleInitial, lastName }),
        code: candidateCode(r.candidateId),
        linkLabel: r.linkLabel ?? intake?.linkLabel ?? null,
        submittedAt: intake?.submittedAt ?? r.createdAt,
        returning: intake?.returning ?? false,
        employeeHere: intake?.employeeHere ?? [],
        elsewhere: intake?.elsewhere ?? [],
        answers: intake?.answers ?? [],
        coverNote: intake?.coverNote ?? null,
      })),
    };
  });

  /* ---------------- Candidate documents ---------------- */

  const docParams = z.object({ id: z.coerce.number().int().positive(), docId: z.coerce.number().int().positive() });

  app.get('/candidates/:id/photo', view, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const [cand] = await db.select().from(candidates).where(and(eq(candidates.id, id), isNull(candidates.deletedAt)));
    if (!cand?.photoStored) throw new NotFoundError('No photo on this record');
    return sendUpload(reply, { storedName: cand.photoStored, fileName: 'photo.jpg' });
  });

  app.post('/candidates/:id/photo', manage, async (req) => {
    const { id } = idParam.parse(req.params);
    const photo = await uploadedPhoto(req);
    return db.transaction(async (tx) => {
      const [cand] = await tx.select().from(candidates).where(and(eq(candidates.id, id), isNull(candidates.deletedAt)));
      if (!cand) throw new NotFoundError('Candidate not found');
      const saved = await storeBuffer(tx, photo, 'photo.jpg', 'image/jpeg', { asIs: true });
      await tx.update(candidates).set({ photoStored: saved.storedName }).where(eq(candidates.id, id));
      if (cand.photoStored) await deleteUpload(cand.photoStored, tx);
      await writeAudit(tx, req, {
        action: 'update',
        entity: 'candidate',
        entityId: id,
        summary: `${cand.photoStored ? 'changed' : 'set'} the photo of ${fullName(cand)}`,
      });
      return { photoStored: saved.storedName };
    });
  });

  app.delete('/candidates/:id/photo', manage, async (req) => {
    const { id } = idParam.parse(req.params);
    await db.transaction(async (tx) => {
      const [cand] = await tx.select().from(candidates).where(and(eq(candidates.id, id), isNull(candidates.deletedAt)));
      if (!cand) throw new NotFoundError('Candidate not found');
      if (!cand.photoStored) return;
      await tx.update(candidates).set({ photoStored: null }).where(eq(candidates.id, id));
      await deleteUpload(cand.photoStored, tx);
      await writeAudit(tx, req, { action: 'update', entity: 'candidate', entityId: id, summary: `removed the photo of ${fullName(cand)}` });
    });
    return { photoStored: null };
  });

  app.post('/candidates/:id/documents', manage, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const file = await req.file();
    if (!file) throw new ValidationError('Attach a file');
    const field = file.fields.type;
    const raw = field && !Array.isArray(field) && field.type === 'field' ? String(field.value) : 'resume';
    const type = raw === 'other' ? 'other' : 'resume';
    const [cand] = await db.select().from(candidates).where(and(eq(candidates.id, id), isNull(candidates.deletedAt)));
    if (!cand) {
      file.file.resume();
      throw new NotFoundError('Candidate not found');
    }
    let photoSet = false;
    const doc = await db.transaction(async (tx) => {
      const saved = await saveUpload(file, tx);
      const [row] = await tx
        .insert(candidateDocuments)
        .values({
          candidateId: id,
          type,
          fileName: saved.fileName,
          storedName: saved.storedName,
          mimeType: saved.mimeType,
          sizeBytes: saved.sizeBytes,
          uploadedBy: req.auth.userId,
        })
        .returning();
      await writeAudit(tx, req, {
        action: 'upload',
        entity: 'candidate_document',
        entityId: row.id,
        summary: `uploaded ${type === 'resume' ? 'the CV' : 'a document'} of ${fullName(cand)}`,
        after: { candidateId: id, type, fileName: row.fileName, sizeBytes: row.sizeBytes },
      });
      // the picture in the CV becomes the candidate's photo when they have none
      if (!cand.photoStored) {
        const stored = await readUpload(saved.storedName, tx);
        const photo = stored && (await storePhotoFrom(tx, stored.body, stored.mimeType));
        if (photo) {
          await tx.update(candidates).set({ photoStored: photo }).where(eq(candidates.id, id));
          await writeAudit(tx, req, { action: 'update', entity: 'candidate', entityId: id, summary: `set the photo of ${fullName(cand)} from the uploaded ${type === 'resume' ? 'CV' : 'document'}` });
          photoSet = true;
        }
      }
      return row;
    });
    const { storedName: _s, deletedAt: _d, ...document } = doc;
    return reply.status(201).send({ document, photoSet });
  });

  app.get('/candidates/:id/documents/:docId/download', view, async (req, reply) => {
    const { id, docId } = docParams.parse(req.params);
    const { download } = z.object({ download: z.enum(['1', 'true']).optional() }).parse(req.query);
    const [doc] = await db
      .select()
      .from(candidateDocuments)
      .where(and(eq(candidateDocuments.id, docId), eq(candidateDocuments.candidateId, id), isNull(candidateDocuments.deletedAt)));
    if (!doc) throw new NotFoundError('Document not found');
    return sendUpload(reply, doc, !download);
  });

  app.delete('/candidates/:id/documents/:docId', manage, async (req) => {
    const { id, docId } = docParams.parse(req.params);
    const [doc] = await db
      .select()
      .from(candidateDocuments)
      .where(and(eq(candidateDocuments.id, docId), eq(candidateDocuments.candidateId, id), isNull(candidateDocuments.deletedAt)));
    if (!doc) throw new NotFoundError('Document not found');
    await db.update(candidateDocuments).set({ deletedAt: new Date() }).where(eq(candidateDocuments.id, docId));
    await writeAudit(db, req, {
      action: 'delete',
      entity: 'candidate_document',
      entityId: docId,
      summary: `removed the file ${doc.fileName} from a candidate`,
      before: { candidateId: id, type: doc.type, fileName: doc.fileName },
    });
    return { ok: true };
  });
}

/** Files on a candidate, newest first, for the profile. */
export async function candidateDocumentRows(candidateId: number) {
  return db
    .select({
      id: candidateDocuments.id,
      type: candidateDocuments.type,
      fileName: candidateDocuments.fileName,
      mimeType: candidateDocuments.mimeType,
      sizeBytes: candidateDocuments.sizeBytes,
      uploadedAt: candidateDocuments.uploadedAt,
      uploadedByName: users.name,
    })
    .from(candidateDocuments)
    .leftJoin(users, eq(users.id, candidateDocuments.uploadedBy))
    .where(and(eq(candidateDocuments.candidateId, candidateId), isNull(candidateDocuments.deletedAt)))
    .orderBy(desc(candidateDocuments.id));
}

/** The newest CV on a candidate, if any. */
export async function latestCv(tx: Tx, candidateId: number) {
  const [doc] = await tx
    .select()
    .from(candidateDocuments)
    .where(and(eq(candidateDocuments.candidateId, candidateId), eq(candidateDocuments.type, 'resume'), isNull(candidateDocuments.deletedAt)))
    .orderBy(desc(candidateDocuments.id))
    .limit(1);
  return doc ?? null;
}
