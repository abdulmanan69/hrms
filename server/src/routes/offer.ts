/**
 * Offers. The interviewer (or HR) sets the monthly salary; the application
 * moves to Offer made. HR sends the candidate their offer link. The candidate
 * opens it without signing in, reads the offer, draws a signature and types
 * their name. That makes the signed offer letter (a PDF kept with the
 * candidate's documents) and moves the application to Offer accepted.
 *
 * Signed-in, mounted at /api/v1/recruitment:
 *   GET  /offer/defaults               the company's standard terms
 *   POST /applications/:id/offer       set or change the offer
 *
 * Public, mounted at /api/v1/public:
 *   GET  /offer/:token                 the offer to show
 *   POST /offer/:token/accept          sign it: multipart with signedName, signature (PNG data URL),
 *                                      agree, and the photos cnicFront and cnicBack
 */
import { randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { config } from '../config.js';
import { db, rootDb, runInCompany, type Tx } from '../db/client.js';
import { applications, candidateDocuments, candidates, companies, interviews, stageHistory, type ApplicationOffer } from '../db/schema.js';
import { can, requirePermission } from '../auth/plugin.js';
import { notify, writeAudit } from '../lib/audit.js';
import { AppError, ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../lib/errors.js';
import { storeBuffer, uploadMime, uploadProblem } from '../lib/uploads.js';
import { scanIdCard } from '../services/idScan.js';
import { logoDataUrl, logoPng } from '../services/logo.js';
import { renderOfferLetter } from '../services/offerLetterPdf.js';
import { fullName, userIdsWithPermission } from '../services/people.js';
import { CLOSED_STATUSES, applyStage, candidateCode, optDate, stageLabel } from '../services/recruitment.js';
import { getSetting, setSetting } from '../services/settings.js';

type AppRow = typeof applications.$inferSelect;
type CandidateRow = typeof candidates.$inferSelect;

const pkr = new Intl.NumberFormat('en-PK', { maximumFractionDigits: 0 });
const fmtWhen = new Intl.DateTimeFormat('en-GB', { timeZone: config.TZ_BUSINESS, dateStyle: 'medium', timeStyle: 'short' });

export const offerFields = {
  amount: z.number().int('must be a whole number of rupees').min(1000, 'looks too low for a monthly salary').max(100_000_000),
  joiningDate: optDate,
  trainingStart: optDate,
  trainingEnd: optDate,
  stipend: z.preprocess((v) => (v === '' || v === 0 ? null : v), z.number().int('must be a whole number of rupees').min(100, 'looks too low for a monthly stipend').max(100_000_000).nullable().optional()),
  terms: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().trim().max(4000).nullable().optional()),
};
export type OfferInput = { amount: number; joiningDate?: string | null; trainingStart?: string | null; trainingEnd?: string | null; stipend?: number | null; terms?: string | null };

/** Is this user on the panel of an interview for the application? */
export async function isInterviewerOf(tx: Tx | typeof db, applicationId: number, userId: number): Promise<boolean> {
  const [row] = await tx
    .select({ id: interviews.id })
    .from(interviews)
    .where(and(eq(interviews.applicationId, applicationId), sql`${userId} = any(${interviews.interviewerIds})`))
    .limit(1);
  return !!row;
}

/**
 * Sets (or changes) the offer and moves the application to Offer made.
 * Callers check who may do it; `current` must be locked.
 */
export async function makeOffer(tx: Tx, req: FastifyRequest, current: AppRow, cand: CandidateRow, input: OfferInput): Promise<AppRow> {
  if (CLOSED_STATUSES.includes(current.status)) throw new ConflictError(`This application is ${current.status}; reopen it before making an offer`);
  if (current.offer?.acceptedAt || current.currentStage === 'offer_accepted') {
    throw new ConflictError(`${fullName(cand)} has already accepted the offer; it can no longer be changed`);
  }
  const terms = input.terms?.trim() || current.offer?.terms || (await getSetting(tx, 'offer')).terms;
  // left out (the interviewer's evaluation form has no training dates): keep what HR already set
  const trainingStart = input.trainingStart !== undefined ? input.trainingStart : (current.offer?.trainingStart ?? null);
  const trainingEnd = trainingStart ? (input.trainingEnd !== undefined ? input.trainingEnd : (current.offer?.trainingEnd ?? null)) : null;
  if (trainingStart && trainingEnd && trainingEnd < trainingStart) throw new ValidationError('The training cannot end before it starts');
  // the stipend belongs to the training: without training dates there is none
  const stipend = trainingStart ? (input.stipend !== undefined ? (input.stipend ?? null) : (current.offer?.stipend ?? null)) : null;
  if (input.stipend && !trainingStart) throw new ValidationError('Enter the training dates the stipend is paid for');
  if (stipend && stipend > input.amount) throw new ValidationError('The training stipend is higher than the salary offered');
  const offer: ApplicationOffer = {
    amount: input.amount,
    joiningDate: input.joiningDate ?? null,
    trainingStart,
    trainingEnd,
    stipend,
    terms,
    madeBy: req.auth.userId,
    madeByName: req.auth.name ?? null,
    madeAt: new Date().toISOString(),
    acceptedAt: null,
    signedName: null,
    signedIp: null,
    documentId: null,
  };
  const changing = !!current.offer;
  const [withOffer] = await tx
    .update(applications)
    // the link stays the same when the amount changes, so a message already sent keeps working
    .set({ offer, offerToken: current.offerToken ?? randomBytes(16).toString('base64url'), updatedAt: new Date() })
    .where(eq(applications.id, current.id))
    .returning();
  const line = `PKR ${pkr.format(offer.amount)} a month${offer.joiningDate ? `, joining ${offer.joiningDate}` : ''}`;
  let application = withOffer;
  if (withOffer.currentStage !== 'offer_made') {
    application = await applyStage(tx, req, withOffer, cand, 'offer_made', `Offer: ${line}`, {}, `made an offer to ${fullName(cand)}: ${line}`);
  } else {
    await writeAudit(tx, req, {
      action: 'update',
      entity: 'application',
      entityId: current.id,
      summary: `${changing ? 'changed the offer' : 'set the offer'} to ${fullName(cand)}: ${line}`,
      before: { amount: current.offer?.amount ?? null, joiningDate: current.offer?.joiningDate ?? null, stipend: current.offer?.stipend ?? null },
      after: { amount: offer.amount, joiningDate: offer.joiningDate, stipend: offer.stipend ?? null },
    });
  }
  const who = await userIdsWithPermission(tx, 'recruitment.manage');
  await notify(
    tx,
    [...who, current.ownerRecruiterId].filter((uid) => uid !== req.auth.userId),
    {
      title: `${changing ? 'Offer changed' : 'Offer to send'}: ${fullName(cand)}`,
      body: `${current.positionApplied}, ${line}. Copy the message with the offer link and send it to the candidate.`,
      link: `/recruitment/candidates/${cand.id}`,
    },
  );
  return application;
}

const EMPTY_MESSAGES = { interview: '', offer: '', rejection: '', hire: '' };

export async function offerAdminRoutes(app: FastifyInstance): Promise<void> {
  const view = { preHandler: requirePermission('recruitment.view') };

  app.get('/offer/defaults', view, async () => ({ terms: (await getSetting(db, 'offer')).terms }));

  // The company's wording for the ready-made messages. {placeholders} are filled in the browser.
  app.get('/messages', view, async () => ({ templates: { ...EMPTY_MESSAGES, ...(await getSetting(db, 'messages')) } }));

  app.put('/messages', { preHandler: requirePermission('recruitment.manage') }, async (req) => {
    const text = z.string().trim().max(2000);
    const body = z.object({ interview: text, offer: text, rejection: text, hire: text }).partial().parse(req.body);
    if (body.offer && !body.offer.includes('{link}')) {
      throw new ValidationError('The offer message must contain {link}, or the candidate has no way to sign');
    }
    const templates = { ...EMPTY_MESSAGES, ...(await getSetting(db, 'messages')), ...body };
    await setSetting(db, 'messages', templates, req.auth.userId);
    return { templates };
  });

  app.post('/applications/:id/offer', view, async (req) => {
    const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(req.params);
    const body = z.object({ ...offerFields, saveTerms: z.boolean().optional() }).parse(req.body);
    if (!can(req.auth, 'recruitment.manage') && !(await isInterviewerOf(db, id, req.auth.userId))) {
      throw new ForbiddenError('Only the interviewer of this candidate or a recruiter can make the offer');
    }
    return db.transaction(async (tx) => {
      const [current] = await tx.select().from(applications).where(eq(applications.id, id)).for('update');
      if (!current) throw new NotFoundError('Application not found');
      const [cand] = await tx.select().from(candidates).where(eq(candidates.id, current.candidateId));
      if (!cand || cand.deletedAt) throw new NotFoundError('Candidate not found');
      const application = await makeOffer(tx, req, current, cand, body);
      if (body.saveTerms && body.terms && can(req.auth, 'recruitment.manage')) {
        await setSetting(tx, 'offer', { terms: body.terms }, req.auth.userId);
      }
      return { application: withOfferPath(application, true) };
    });
  });
}

/** An application as the web shows it: the secret token becomes the link path, for those who may send it. */
export function withOfferPath<T extends { offerToken: string | null }>(row: T, maySend: boolean): Omit<T, 'offerToken'> & { offerPath: string | null } {
  const { offerToken, ...rest } = row;
  return { ...rest, offerPath: maySend && offerToken ? `/offer/${offerToken}` : null };
}

/* ------------------------------------------------------------------ */
/* Public                                                              */
/* ------------------------------------------------------------------ */

async function findOffer(token: string) {
  if (!/^[A-Za-z0-9_-]{16,40}$/.test(token)) throw new NotFoundError('This offer link does not exist');
  const [row] = await rootDb
    .select({ app: applications, cand: candidates, company: companies.name, companyStatus: companies.status })
    .from(applications)
    .innerJoin(candidates, and(eq(candidates.companyId, applications.companyId), eq(candidates.id, applications.candidateId)))
    .innerJoin(companies, eq(companies.id, applications.companyId))
    .where(eq(applications.offerToken, token));
  if (!row || !row.app.offer || row.cand.deletedAt || row.companyStatus !== 'active') throw new NotFoundError('This offer link does not exist');
  return row;
}

type OfferState = 'open' | 'accepted' | 'closed';
function stateOf(app: AppRow): OfferState {
  if (app.offer?.acceptedAt) return 'accepted';
  return app.currentStage === 'offer_made' && !CLOSED_STATUSES.includes(app.status) ? 'open' : 'closed';
}

export async function publicOfferRoutes(app: FastifyInstance): Promise<void> {
  const tokenParam = z.object({ token: z.string().max(60) });

  app.get('/offer/:token', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    const { app: a, cand, company } = await findOffer(tokenParam.parse(req.params).token);
    const offer = a.offer!;
    return {
      company,
      logo: await runInCompany(a.companyId, (tx) => logoDataUrl(tx)),
      name: fullName(cand),
      position: a.positionApplied,
      amount: offer.amount,
      joiningDate: offer.joiningDate,
      trainingStart: offer.trainingStart ?? null,
      trainingEnd: offer.trainingEnd ?? null,
      stipend: offer.stipend ?? null,
      terms: offer.terms,
      offeredOn: offer.madeAt,
      state: stateOf(a),
      acceptedAt: offer.acceptedAt,
      signedName: offer.signedName,
    };
  });

  app.post(
    '/offer/:token/accept',
    { config: { rateLimit: { max: 10, timeWindow: '10 minutes', keyGenerator: (req) => `offer:${req.ip}` } } },
    async (req, reply) => {
      const found = await findOffer(tokenParam.parse(req.params).token);
      // the signature and name travel as fields, the two sides of the CNIC as files
      if (!req.isMultipart()) throw new ValidationError('Add photos of the front and back of your CNIC');
      const fields: Record<string, string> = {};
      const photos: Record<string, { buffer: Buffer; mime: string | null }> = {};
      for await (const part of req.parts({ limits: { files: 2, fileSize: config.UPLOAD_MAX_MB * 1024 * 1024 } })) {
        if (part.type !== 'file') {
          fields[part.fieldname] = String(part.value);
          continue;
        }
        if ((part.fieldname !== 'cnicFront' && part.fieldname !== 'cnicBack') || photos[part.fieldname]) {
          part.file.resume();
          continue;
        }
        try {
          photos[part.fieldname] = { buffer: await part.toBuffer(), mime: uploadMime(part.filename, part.mimetype) };
        } catch {
          throw new ValidationError(`A CNIC photo is larger than ${config.UPLOAD_MAX_MB} MB. Take it again`);
        }
      }
      const body = z
        .object({
          signedName: z.string().trim().min(3, 'Type your full name').max(80),
          signature: z.string().max(900_000),
          agree: z.literal('true', { errorMap: () => ({ message: 'Tick the box to accept the offer' }) }),
        })
        .parse(fields);
      if (!photos.cnicFront) throw new ValidationError('Add a photo of the front of your CNIC');
      if (!photos.cnicBack) throw new ValidationError('Add a photo of the back of your CNIC');
      const cnicFront = await scanIdCard(photos.cnicFront.buffer, photos.cnicFront.mime ?? '', 'front');
      const cnicBack = await scanIdCard(photos.cnicBack.buffer, photos.cnicBack.mime ?? '', 'back');
      const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(body.signature);
      if (!m) throw new ValidationError('Draw your signature in the box');
      const signature = Buffer.from(m[1], 'base64');
      if (signature.length < 200 || uploadProblem(signature, 'image/png')) throw new ValidationError('Draw your signature in the box');

      const acceptedAt = await runInCompany(found.app.companyId, async (tx) => {
        const [current] = await tx.select().from(applications).where(eq(applications.id, found.app.id)).for('update');
        const state = current ? stateOf(current) : 'closed';
        if (state === 'accepted') throw new ConflictError('This offer has already been signed');
        if (state === 'closed') throw new AppError(410, 'This offer is no longer open. Contact the person who sent it to you', 'offer_closed');
        const offer = current.offer!;
        const now = new Date();
        let pdf: Buffer;
        try {
          pdf = await renderOfferLetter({
            company: found.company,
            logo: await logoPng(tx),
            candidateName: fullName(found.cand),
            position: current.positionApplied,
            amount: offer.amount,
            joiningDate: offer.joiningDate,
            trainingStart: offer.trainingStart ?? null,
            trainingEnd: offer.trainingEnd ?? null,
            stipend: offer.stipend ?? null,
            terms: offer.terms,
            offeredBy: offer.madeByName,
            offeredOn: offer.madeAt.slice(0, 10),
            signedName: body.signedName,
            signature,
            signedAt: `${fmtWhen.format(now)} (${config.TZ_BUSINESS})`,
            signedIp: req.ip ?? null,
            reference: `${candidateCode(found.cand.id)}-${current.id}`,
          });
        } catch (err) {
          req.log.warn({ err, application: current.id }, 'offer letter could not be made from the signature sent');
          throw new ValidationError('The signature could not be read. Clear the box and sign again');
        }
        const saved = await storeBuffer(tx, pdf, `Signed offer letter - ${fullName(found.cand)}.pdf`, 'application/pdf');
        const [doc] = await tx
          .insert(candidateDocuments)
          .values({
            candidateId: found.cand.id,
            type: 'offer_letter',
            fileName: saved.fileName,
            storedName: saved.storedName,
            mimeType: saved.mimeType,
            sizeBytes: saved.sizeBytes,
            uploadedBy: null,
          })
          .returning({ id: candidateDocuments.id });
        // the CNIC the candidate photographed while signing, kept beside the letter
        for (const [type, scan, label] of [
          ['cnic', cnicFront, 'CNIC front'],
          ['cnic_back', cnicBack, 'CNIC back'],
        ] as const) {
          const kept = await storeBuffer(tx, scan, `${label} - ${fullName(found.cand)}.jpg`, 'image/jpeg', { asIs: true });
          await tx.insert(candidateDocuments).values({
            candidateId: found.cand.id,
            type,
            fileName: kept.fileName,
            storedName: kept.storedName,
            mimeType: kept.mimeType,
            sizeBytes: kept.sizeBytes,
            uploadedBy: null,
          });
        }
        const signed = { ...offer, acceptedAt: now.toISOString(), signedName: body.signedName, signedIp: req.ip ?? null, documentId: doc.id };
        await tx
          .update(applications)
          .set({ offer: signed, currentStage: 'offer_accepted', status: 'offered', updatedAt: now })
          .where(eq(applications.id, current.id));
        await tx.insert(stageHistory).values({
          applicationId: current.id,
          fromStage: current.currentStage,
          toStage: 'offer_accepted',
          note: `Signed the offer through the offer link as "${body.signedName}"`,
          userId: null,
        });
        const name = fullName(found.cand);
        await writeAudit(
          tx,
          { userId: null, ip: req.ip ?? null },
          {
            action: 'stage_change',
            entity: 'application',
            entityId: current.id,
            summary: `${name} signed and accepted the offer for ${current.positionApplied}`,
            before: { stage: current.currentStage, status: current.status },
            after: { stage: 'offer_accepted', status: 'offered', signedName: body.signedName, documentId: doc.id },
          },
        );
        const who = await userIdsWithPermission(tx, 'recruitment.manage');
        await notify(tx, [...who, current.ownerRecruiterId, offer.madeBy], {
          title: `Offer accepted: ${name}`,
          body: `${name} signed the offer for ${current.positionApplied}. The signed letter and both sides of the CNIC are on their page; they are ready to hire.`,
          link: `/recruitment/candidates/${found.cand.id}`,
        });
        return signed.acceptedAt;
      });
      return reply.status(201).send({ ok: true, acceptedAt, stage: stageLabel('offer_accepted') });
    },
  );
}
