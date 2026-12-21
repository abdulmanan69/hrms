/**
 * Recruitment / ATS: candidates, applications and their pipeline, interviews,
 * the communication log and follow-ups, and the hire action that converts a
 * candidate into an employee. Rules live in services/recruitment.ts.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, asc, desc, eq, gte, ilike, inArray, isNotNull, isNull, lt, lte, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { db, type DbOrTx, type Tx } from '../db/client.js';
import {
  APPLICATION_STATUSES,
  COMM_CHANNELS,
  COMM_DIRECTIONS,
  DECISION_NEXT_STEPS,
  DECISION_STATUSES,
  EVALUATION_CRITERIA,
  EMPLOYMENT_STATUSES,
  INTERVIEW_MODES,
  INTERVIEW_OUTCOMES,
  PIPELINE_STAGES,
  applications,
  applyLinks,
  auditTrail,
  candidates,
  candidateDocuments,
  communications,
  departments,
  designations,
  employeeDocuments,
  employees,
  interviews,
  roles,
  salaryStructures,
  stageHistory,
  users,
} from '../db/schema.js';
import { can, requirePermission } from '../auth/plugin.js';
import { notify, writeAudit } from '../lib/audit.js';
import { sendCsv, toCsv } from '../lib/csv.js';
import { monthBounds, todayISO } from '../lib/dates.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../lib/errors.js';
import { offsetOf, pageMeta, paginationSchema } from '../lib/pagination.js';
import { config } from '../config.js';
import { activationBlockers, createEmployee } from '../services/employees.js';
import { offerSalaryRows, rowValues } from '../services/offerSalary.js';
import { getSetting } from '../services/settings.js';
import { checkReferences, type EmployeeInput } from '../services/employeeRecords.js';
import { fullName, userIdsWithPermission } from '../services/people.js';
import { elsewhereLine, recordsElsewhere, recordsHere, type PersonKeys } from '../services/elsewhere.js';
import { elsewhereReport, noteReportOpened, reportDocument } from '../services/elsewhereReport.js';
import { copyUpload } from '../lib/uploads.js';
import { candidateDocumentRows, latestCv } from './apply.js';
import { makeOffer, offerFields, withOfferPath } from './offer.js';
import {
  BOARD_STAGES,
  CLOSED_STATUSES,
  applyStage,
  assertMoveAllowed,
  candidateCode,
  candidateFields,
  cnicSchema,
  findDuplicate,
  optDate,
  parseCandidateCode,
  stageLabel,
} from '../services/recruitment.js';

const owner = alias(users, 'owner');
const idParam = z.object({ id: z.coerce.number().int().positive() });
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be a date YYYY-MM-DD');

const candidateNameSql = sql<string>`trim(${candidates.firstName} || ' ' || coalesce(nullif(${candidates.middleInitial}, '') || '. ', '') || ${candidates.lastName})`;

/** Whole days since the application entered its current stage. */
const daysInStageSql = (today: string) =>
  sql<number>`(${today}::date - (coalesce((select max(sh.created_at) from stage_history sh where sh.application_id = ${applications.id}), ${applications.createdAt}) at time zone ${config.TZ_BUSINESS})::date)::int`;

const openApp = () => notInArray(applications.status, CLOSED_STATUSES);

const applicationFields = {
  positionApplied: z.string().trim().min(1, 'is required').max(120),
  departmentId: z.number().int().positive().nullable().optional(),
  applicationDate: isoDate.optional(),
  priorityRank: z.number().int().min(1).max(999).nullable().optional(),
  ownerRecruiterId: z.number().int().positive().nullable().optional(),
  nextFollowupDate: optDate,
};

const fmtWhen = new Intl.DateTimeFormat('en-GB', { timeZone: config.TZ_BUSINESS, dateStyle: 'medium', timeStyle: 'short' });

/* ------------------------------------------------------------------ */
/* Loaders and checks                                                  */
/* ------------------------------------------------------------------ */

async function loadCandidate(tx: DbOrTx, id: number) {
  const [cand] = await tx.select().from(candidates).where(and(eq(candidates.id, id), isNull(candidates.deletedAt)));
  if (!cand) throw new NotFoundError('Candidate not found');
  return cand;
}

async function loadApplication(tx: DbOrTx, id: number, lock = false) {
  const q = tx.select().from(applications).where(eq(applications.id, id));
  const [app] = lock ? await q.for('update') : await q;
  if (!app) throw new NotFoundError('Application not found');
  const cand = await loadCandidate(tx, app.candidateId);
  return { app, cand };
}

async function assertActiveUsers(tx: DbOrTx, ids: Array<number | null | undefined>): Promise<void> {
  const want = [...new Set(ids.filter((x): x is number => typeof x === 'number'))];
  if (want.length === 0) return;
  const rows = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.id, want), eq(users.status, 'active')));
  if (rows.length !== want.length) throw new ValidationError('Pick active users only');
}

async function assertDepartment(tx: DbOrTx, id: number | null | undefined): Promise<void> {
  if (id == null) return;
  const [d] = await tx.select({ id: departments.id }).from(departments).where(eq(departments.id, id));
  if (!d) throw new ValidationError('Department not found');
}

async function userNames(tx: DbOrTx, ids: number[]): Promise<Map<number, string>> {
  const uniq = [...new Set(ids)];
  if (uniq.length === 0) return new Map();
  const rows = await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, uniq));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** CNIC is sensitive: only employees.sensitive sees it in full. */
function maskCnic<T extends { cnic: string | null }>(req: FastifyRequest, row: T): T {
  if (!row.cnic || can(req.auth, 'employees.sensitive')) return row;
  return { ...row, cnic: `*****-*******-${row.cnic.slice(-1)}` };
}

type AppRow = typeof applications.$inferSelect;
type CandidateRow = typeof candidates.$inferSelect;

/** Closes an application as rejected at the stage it reached. `current` must be locked. */
async function rejectApplication(tx: Tx, req: FastifyRequest, current: AppRow, cand: CandidateRow, reason: string | null): Promise<AppRow> {
  if (current.status === 'hired') throw new ConflictError(`${fullName(cand)} is already hired`);
  if (current.status === 'rejected') throw new ConflictError(`${fullName(cand)} is already rejected`);
  const [after] = await tx
    .update(applications)
    .set({ status: 'rejected', nextFollowupDate: null, updatedAt: new Date() })
    .where(eq(applications.id, current.id))
    .returning();
  await tx.insert(stageHistory).values({
    applicationId: current.id,
    fromStage: current.currentStage,
    toStage: current.currentStage,
    note: reason ? `Rejected: ${reason}` : 'Rejected',
    userId: req.auth.userId,
  });
  await writeAudit(tx, req, {
    action: 'reject',
    entity: 'application',
    entityId: current.id,
    summary: `rejected ${fullName(cand)} for ${current.positionApplied} at ${stageLabel(current.currentStage)}`,
    before: { stage: current.currentStage, status: current.status },
    after: { stage: after.currentStage, status: after.status, reason },
  });
  return after;
}

/** 409 with the existing candidate, unless the caller passed force: true. */
function duplicateReply(dup: { id: number; name: string; matchedOn: string }) {
  return {
    error: 'duplicate_candidate',
    message: `${dup.name} (${candidateCode(dup.id)}) already has this ${dup.matchedOn}. Open that record, or save anyway.`,
    candidateId: dup.id,
    details: { candidateId: [String(dup.id)], name: [dup.name], matchedOn: [dup.matchedOn] },
  };
}

/* ------------------------------------------------------------------ */
/* Candidate list filters (shared by the table and the CSV export)     */
/* ------------------------------------------------------------------ */

const listQuery = z.object({
  search: z.string().trim().optional(),
  position: z.string().trim().optional(),
  status: z.enum(APPLICATION_STATUSES).optional(),
  stage: z.enum(PIPELINE_STAGES).optional(),
  source: z.string().trim().optional(),
  ownerId: z.coerce.number().int().optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});

const latestAppJoin = sql`${applications.id} = (select max(a2.id) from applications a2 where a2.candidate_id = ${candidates.id})`;

function listWhere(q: z.infer<typeof listQuery>): SQL | undefined {
  const conds: Array<SQL | undefined> = [isNull(candidates.deletedAt)];
  if (q.search) {
    const term = `%${q.search}%`;
    const asId = parseCandidateCode(q.search);
    conds.push(
      or(
        ilike(candidateNameSql, term),
        ilike(candidates.email, term),
        ilike(candidates.phone, term),
        ilike(applications.positionApplied, term),
        asId != null ? eq(candidates.id, asId) : undefined,
      ),
    );
  }
  if (q.position) conds.push(ilike(applications.positionApplied, `%${q.position}%`));
  if (q.status) conds.push(eq(applications.status, q.status));
  if (q.stage) conds.push(eq(applications.currentStage, q.stage));
  if (q.source) conds.push(ilike(candidates.source, `%${q.source}%`));
  if (q.ownerId) conds.push(eq(applications.ownerRecruiterId, q.ownerId));
  if (q.from) conds.push(gte(applications.applicationDate, q.from));
  if (q.to) conds.push(lte(applications.applicationDate, q.to));
  return and(...conds);
}

const listSelect = {
  id: candidates.id,
  firstName: candidates.firstName,
  middleInitial: candidates.middleInitial,
  lastName: candidates.lastName,
  name: candidateNameSql,
  email: candidates.email,
  phone: candidates.phone,
  city: candidates.city,
  country: candidates.country,
  source: candidates.source,
  createdAt: candidates.createdAt,
  applicationId: applications.id,
  positionApplied: applications.positionApplied,
  applicationDate: applications.applicationDate,
  status: applications.status,
  currentStage: applications.currentStage,
  nextFollowupDate: applications.nextFollowupDate,
  hiredSipId: applications.hiredSipId,
  ownerId: owner.id,
  ownerName: owner.name,
  applicationCount: sql<number>`(select count(*)::int from applications a3 where a3.candidate_id = ${candidates.id})`,
};

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

export async function recruitmentRoutes(app: FastifyInstance): Promise<void> {
  const view = { preHandler: requirePermission('recruitment.view') };
  const manage = { preHandler: requirePermission('recruitment.manage') };

  /* ---------------- Lookups ---------------- */

  /**
   * Is this person an employee, now or before, of another company here?
   * Asked by the candidate, hire and employee forms as the CNIC or phone is
   * typed. Matches on a full CNIC or a full phone number only.
   */
  app.post('/elsewhere', { preHandler: requirePermission('recruitment.manage', 'employees.manage') }, async (req) => {
    const body = z
      .object({
        cnic: z.string().trim().max(30).nullish(),
        phones: z.array(z.string().trim().max(40).nullable()).max(4).optional(),
      })
      .parse(req.body);
    return { data: await recordsElsewhere({ cnic: body.cnic, phones: body.phones }, req.auth.companyId) };
  });

  /**
   * The full record another company holds on a person being looked at here:
   * a candidate, an employee, or the CNIC and phones typed in a form. The
   * person's CNIC or phone must match the other company's record. Written to
   * the audit trail of both companies.
   */
  app.post('/elsewhere/report', { preHandler: requirePermission('employees.elsewhere') }, async (req) => {
    const body = z
      .object({
        companyId: z.number().int().positive(),
        sipId: z.string().trim().min(1).max(40),
        candidateId: z.number().int().positive().optional(),
        employeeSipId: z.string().trim().min(1).max(40).optional(),
        cnic: z.string().trim().max(30).nullish(),
        phones: z.array(z.string().trim().max(40).nullable()).max(4).optional(),
      })
      .parse(req.body);
    let keys: PersonKeys = { cnic: body.cnic, phones: body.phones };
    let subject = 'a person being added';
    if (body.candidateId) {
      const [c] = await db.select().from(candidates).where(eq(candidates.id, body.candidateId));
      if (!c) throw new NotFoundError('Candidate not found');
      keys = { cnic: c.cnic, phones: [c.phone, c.altPhone] };
      subject = `candidate ${fullName(c)}`;
    } else if (body.employeeSipId) {
      const [e] = await db.select().from(employees).where(eq(employees.sipId, body.employeeSipId));
      if (!e) throw new NotFoundError('Employee not found');
      keys = { cnic: e.cnic, phones: [e.phone, e.altPhone] };
      subject = `employee ${fullName(e)}`;
    }
    const report = await elsewhereReport(keys, req.auth.companyId, req.auth.userId, body.companyId, body.sipId);
    if (!report) throw new NotFoundError('No record of this person at that company');
    await writeAudit(db, req, {
      action: 'view',
      entity: 'elsewhere_report',
      entityId: `${body.companyId}:${body.sipId}`,
      summary: `opened the full record ${report.company} holds on ${report.person.name} (${subject})`,
      after: { company: report.company, sipId: body.sipId, matchedOn: report.matchedOn },
    });
    await noteReportOpened(body.companyId, body.sipId, report.person.name, { name: req.auth.name, company: req.auth.companyName }, req.ip ?? null);
    return report;
  });

  /** A document of such a report, by the token the report gave to this user. */
  app.get('/elsewhere/document/:token', { preHandler: requirePermission('employees.elsewhere') }, async (req, reply) => {
    const { token } = z.object({ token: z.string().min(20).max(80) }).parse(req.params);
    const { download } = z.object({ download: z.enum(['1', 'true']).optional() }).parse(req.query);
    const file = await reportDocument(token, req.auth.userId);
    if (!file) throw new NotFoundError('This link is no longer valid. Open the report again');
    const inline = !download && (file.mimeType === 'application/pdf' || file.mimeType.startsWith('image/'));
    return reply
      .header('content-type', file.mimeType)
      .header('content-length', file.body.length)
      .header('cache-control', 'private, no-store')
      .header('x-content-type-options', 'nosniff')
      .header('content-disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.fileName)}`)
      .send(file.body);
  });

  /** Active users for owner and interviewer pickers; recruiters first. */
  app.get('/users', view, async () => {
    const rows = await db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        recruiter: sql<boolean>`(${roles.permissions} && array['recruitment.manage', '*']::text[])`,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .where(eq(users.status, 'active'))
      .orderBy(asc(users.name));
    rows.sort((a, b) => Number(b.recruiter) - Number(a.recruiter));
    return { data: rows };
  });

  /** Distinct positions applied for, for filters and the add form. */
  app.get('/positions', view, async () => {
    const rows = await db
      .selectDistinct({ position: applications.positionApplied })
      .from(applications)
      .orderBy(asc(applications.positionApplied));
    return { data: rows.map((r) => r.position) };
  });

  /* ---------------- Summary (dashboard) ---------------- */

  app.get('/summary', view, async () => {
    const today = todayISO();
    const month = today.slice(0, 7);
    const { start, end } = monthBounds(month);
    const live = and(isNull(candidates.deletedAt));

    const [totals] = await db
      .select({
        candidates: sql<number>`count(distinct ${candidates.id})::int`,
        applications: sql<number>`count(${applications.id})::int`,
        open: sql<number>`count(${applications.id}) filter (where ${applications.status} not in ('rejected','hired'))::int`,
        hired: sql<number>`count(${applications.id}) filter (where ${applications.status} = 'hired')::int`,
        rejected: sql<number>`count(${applications.id}) filter (where ${applications.status} = 'rejected')::int`,
        followupsDue: sql<number>`count(${applications.id}) filter (where ${applications.status} not in ('rejected','hired') and ${applications.nextFollowupDate} <= ${today})::int`,
      })
      .from(candidates)
      .leftJoin(applications, eq(applications.candidateId, candidates.id))
      .where(live);

    const stageRows = await db
      .select({ stage: applications.currentStage, count: sql<number>`count(*)::int` })
      .from(applications)
      .innerJoin(candidates, eq(applications.candidateId, candidates.id))
      .where(and(live, openApp()))
      .groupBy(applications.currentStage);
    const byStageMap = new Map(stageRows.map((r) => [r.stage, r.count]));

    const [hires] = await db
      .select({ n: sql<number>`count(distinct ${stageHistory.applicationId})::int` })
      .from(stageHistory)
      .where(
        and(
          eq(stageHistory.toStage, 'hired'),
          sql`(${stageHistory.createdAt} at time zone ${config.TZ_BUSINESS})::date between ${start} and ${end}`,
        ),
      );

    const [upcoming] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(interviews)
      .where(and(gte(interviews.scheduledAt, new Date()), isNull(interviews.outcome)));

    const recent = await db
      .select({
        id: auditTrail.id,
        at: auditTrail.createdAt,
        userName: users.name,
        summary: auditTrail.summary,
        entity: auditTrail.entity,
        entityId: auditTrail.entityId,
      })
      .from(auditTrail)
      .leftJoin(users, eq(auditTrail.userId, users.id))
      .where(inArray(auditTrail.entity, ['candidate', 'application', 'interview', 'communication']))
      .orderBy(desc(auditTrail.id))
      .limit(10);

    return {
      totals: { ...totals, interviewsUpcoming: upcoming.n },
      byStage: BOARD_STAGES.map((stage) => ({ stage, label: stageLabel(stage), count: byStageMap.get(stage) ?? 0 })),
      hiresThisMonth: hires.n,
      month,
      recent,
    };
  });

  /* ---------------- Pipeline board ---------------- */

  app.get('/pipeline', view, async (req) => {
    const q = z
      .object({ position: z.string().trim().optional(), ownerId: z.coerce.number().int().optional(), search: z.string().trim().optional() })
      .parse(req.query);
    const today = todayISO();
    const conds: Array<SQL | undefined> = [isNull(candidates.deletedAt), openApp()];
    if (q.position) conds.push(eq(applications.positionApplied, q.position));
    if (q.ownerId) conds.push(eq(applications.ownerRecruiterId, q.ownerId));
    if (q.search) {
      const asId = parseCandidateCode(q.search);
      conds.push(
        or(
          ilike(candidateNameSql, `%${q.search}%`),
          ilike(applications.positionApplied, `%${q.search}%`),
          asId != null ? eq(candidates.id, asId) : undefined,
        ),
      );
    }
    const rows = await db
      .select({
        applicationId: applications.id,
        candidateId: candidates.id,
        name: candidateNameSql,
        positionApplied: applications.positionApplied,
        stage: applications.currentStage,
        status: applications.status,
        priorityRank: applications.priorityRank,
        ownerId: owner.id,
        ownerName: owner.name,
        nextFollowupDate: applications.nextFollowupDate,
        daysInStage: daysInStageSql(today),
      })
      .from(applications)
      .innerJoin(candidates, eq(applications.candidateId, candidates.id))
      .leftJoin(owner, eq(applications.ownerRecruiterId, owner.id))
      .where(and(...conds))
      .orderBy(sql`${applications.priorityRank} asc nulls last`, asc(applications.updatedAt));

    const [hired] = await db
      .select({
        total: sql<number>`count(*)::int`,
        thisMonth: sql<number>`count(*) filter (where exists (select 1 from stage_history sh where sh.application_id = ${applications.id} and sh.to_stage = 'hired' and to_char(sh.created_at at time zone ${config.TZ_BUSINESS}, 'YYYY-MM') = ${today.slice(0, 7)}))::int`,
      })
      .from(applications)
      .where(eq(applications.status, 'hired'));

    return {
      today,
      columns: BOARD_STAGES.map((stage) => ({
        stage,
        label: stageLabel(stage),
        items: rows.filter((r) => r.stage === stage),
      })),
      hired,
    };
  });

  /* ---------------- Candidates ---------------- */

  app.get('/candidates', view, async (req) => {
    const q = listQuery.parse(req.query);
    const p = paginationSchema.parse(req.query);
    const where = listWhere(q);
    const rows = await db
      .select(listSelect)
      .from(candidates)
      .leftJoin(applications, latestAppJoin)
      .leftJoin(owner, eq(applications.ownerRecruiterId, owner.id))
      .where(where)
      .orderBy(desc(candidates.id))
      .limit(p.pageSize)
      .offset(offsetOf(p));
    const [{ n }] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(candidates)
      .leftJoin(applications, latestAppJoin)
      .where(where);
    return { data: rows, meta: pageMeta(p, n) };
  });

  app.get('/candidates/export.csv', view, async (req, reply) => {
    const q = listQuery.parse(req.query);
    const rows = await db
      .select({ ...listSelect, altPhone: candidates.altPhone, postalCode: candidates.postalCode, state: candidates.state })
      .from(candidates)
      .leftJoin(applications, latestAppJoin)
      .leftJoin(owner, eq(applications.ownerRecruiterId, owner.id))
      .where(listWhere(q))
      .orderBy(desc(candidates.id))
      .limit(20000);
    const csv = toCsv(
      ['Candidate ID', 'Name', 'Email', 'Phone', 'Alt phone', 'City', 'State', 'Postal code', 'Country', 'Source', 'Position', 'Applied', 'Stage', 'Status', 'Owner', 'Next follow-up', 'SIP ID'],
      rows.map((r) => [
        candidateCode(r.id),
        r.name,
        r.email,
        r.phone,
        r.altPhone,
        r.city,
        r.state,
        r.postalCode,
        r.country,
        r.source,
        r.positionApplied,
        r.applicationDate,
        r.currentStage ? stageLabel(r.currentStage) : null,
        r.status ? stageLabel(r.status) : null,
        r.ownerName,
        r.nextFollowupDate,
        r.hiredSipId,
      ]),
    );
    return sendCsv(reply, `candidates-${todayISO()}.csv`, csv);
  });

  app.post('/candidates', manage, async (req, reply) => {
    const body = z
      .object({
        ...candidateFields,
        application: z.object(applicationFields),
        force: z.boolean().optional(),
      })
      .parse(req.body);
    if (!body.email && !body.phone) throw new ValidationError('Add an email or a phone number so the candidate can be reached');
    if (!body.force) {
      const dup = await findDuplicate(db, body);
      if (dup) return reply.status(409).send(duplicateReply(dup));
    }
    await assertActiveUsers(db, [body.application.ownerRecruiterId]);
    await assertDepartment(db, body.application.departmentId);

    const result = await db.transaction(async (tx) => {
      const { application: a, force: _f, ...c } = body;
      const [cand] = await tx
        .insert(candidates)
        .values({ ...c, createdBy: req.auth.userId })
        .returning();
      const ownerId = a.ownerRecruiterId === undefined ? req.auth.userId : a.ownerRecruiterId;
      const [application] = await tx
        .insert(applications)
        .values({
          candidateId: cand.id,
          positionApplied: a.positionApplied,
          departmentId: a.departmentId ?? null,
          applicationDate: a.applicationDate ?? todayISO(),
          priorityRank: a.priorityRank ?? null,
          ownerRecruiterId: ownerId,
          nextFollowupDate: a.nextFollowupDate ?? null,
        })
        .returning();
      await tx.insert(stageHistory).values({
        applicationId: application.id,
        fromStage: null,
        toStage: 'application_received',
        note: 'Application created',
        userId: req.auth.userId,
      });
      await writeAudit(tx, req, {
        action: 'create',
        entity: 'candidate',
        entityId: cand.id,
        summary: `added candidate ${fullName(cand)} for ${application.positionApplied}`,
        after: { candidate: cand, application },
      });
      if (ownerId && ownerId !== req.auth.userId) {
        await notify(tx, [ownerId], {
          title: 'Candidate assigned to you',
          body: `${fullName(cand)} for ${application.positionApplied}`,
          link: `/recruitment/candidates/${cand.id}`,
        });
      }
      return { candidate: cand, application };
    });
    // tell HR when the applicant is, or was, an employee of another company here
    const elsewhere = await recordsElsewhere({ cnic: result.candidate.cnic, phones: [result.candidate.phone, result.candidate.altPhone] }, req.auth.companyId);
    if (elsewhere.length) {
      const who = await userIdsWithPermission(db, 'recruitment.manage');
      await notify(db, [...who, req.auth.userId], {
        title: `${fullName(result.candidate)} is on record at another company`,
        body: elsewhere.map((r) => elsewhereLine(r)).join('; ').slice(0, 480),
        link: `/recruitment/candidates/${result.candidate.id}`,
      });
    }
    return reply.status(201).send({ ...result, candidate: maskCnic(req, result.candidate), elsewhere });
  });

  app.get('/candidates/:id', view, async (req) => {
    const { id } = idParam.parse(req.params);
    const cand = await loadCandidate(db, id);
    const today = todayISO();
    const apps = await db
      .select({
        id: applications.id,
        positionApplied: applications.positionApplied,
        departmentId: applications.departmentId,
        departmentName: departments.name,
        applicationDate: applications.applicationDate,
        status: applications.status,
        currentStage: applications.currentStage,
        priorityRank: applications.priorityRank,
        ownerId: applications.ownerRecruiterId,
        ownerName: owner.name,
        nextFollowupDate: applications.nextFollowupDate,
        hiredSipId: applications.hiredSipId,
        applyLinkId: applications.applyLinkId,
        linkLabel: applyLinks.label,
        intake: applications.intake,
        offer: applications.offer,
        offerToken: applications.offerToken,
        createdAt: applications.createdAt,
        updatedAt: applications.updatedAt,
        daysInStage: daysInStageSql(today),
      })
      .from(applications)
      .leftJoin(owner, eq(applications.ownerRecruiterId, owner.id))
      .leftJoin(departments, eq(applications.departmentId, departments.id))
      .leftJoin(applyLinks, eq(applications.applyLinkId, applyLinks.id))
      .where(eq(applications.candidateId, id))
      .orderBy(desc(applications.id));
    const appIds = apps.map((a) => a.id);

    const history = appIds.length
      ? await db
          .select({
            id: stageHistory.id,
            applicationId: stageHistory.applicationId,
            fromStage: stageHistory.fromStage,
            toStage: stageHistory.toStage,
            note: stageHistory.note,
            userName: users.name,
            at: stageHistory.createdAt,
          })
          .from(stageHistory)
          .leftJoin(users, eq(stageHistory.userId, users.id))
          .where(inArray(stageHistory.applicationId, appIds))
          .orderBy(desc(stageHistory.id))
      : [];

    const ivs = appIds.length
      ? await db.select().from(interviews).where(inArray(interviews.applicationId, appIds)).orderBy(desc(interviews.scheduledAt))
      : [];

    const comms = await db
      .select({
        id: communications.id,
        channel: communications.channel,
        direction: communications.direction,
        subject: communications.subject,
        summary: communications.summary,
        occurredAt: communications.occurredAt,
        nextFollowupDate: communications.nextFollowupDate,
        userName: users.name,
      })
      .from(communications)
      .leftJoin(users, eq(communications.userId, users.id))
      .where(eq(communications.candidateId, id))
      .orderBy(desc(communications.occurredAt), desc(communications.id));

    const names = await userNames(db, ivs.flatMap((i) => i.interviewerIds));
    const posById = new Map(apps.map((a) => [a.id, a.positionApplied]));
    return {
      candidate: { ...maskCnic(req, cand), code: candidateCode(cand.id), name: fullName(cand) },
      elsewhere: await recordsElsewhere({ cnic: cand.cnic, phones: [cand.phone, cand.altPhone] }, req.auth.companyId),
      // the same person as an employee of this company (not the record this candidate was hired into)
      inCompany: await recordsHere(db, { cnic: cand.cnic, phones: [cand.phone, cand.altPhone] }, cand.id),
      documents: await candidateDocumentRows(id),
      // the offer link goes only to those who send it; an interviewer may set the offer on their own candidate
      applications: apps.map((a) => ({
        ...withOfferPath(a, can(req.auth, 'recruitment.manage')),
        canOffer: can(req.auth, 'recruitment.manage') || ivs.some((i) => i.applicationId === a.id && i.interviewerIds.includes(req.auth.userId)),
      })),
      stageHistory: history,
      interviews: ivs.map((i) => ({
        ...i,
        positionApplied: posById.get(i.applicationId) ?? null,
        interviewers: i.interviewerIds.map((uid) => ({ id: uid, name: names.get(uid) ?? 'Unknown user' })),
      })),
      communications: comms,
    };
  });

  app.patch('/candidates/:id', manage, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const body = z
      .object({ ...candidateFields, force: z.boolean().optional() })
      .partial()
      .parse(req.body);
    const before = await loadCandidate(db, id);
    const { force, ...patch } = body;
    const touchesContact = patch.email !== undefined || patch.phone !== undefined;
    if (touchesContact && !force) {
      const dup = await findDuplicate(
        db,
        { email: patch.email !== undefined ? patch.email : before.email, phone: patch.phone !== undefined ? patch.phone : before.phone },
        id,
      );
      if (dup) return reply.status(409).send(duplicateReply(dup));
    }
    const after = await db.transaction(async (tx) => {
      const [row] = await tx.update(candidates).set(patch).where(eq(candidates.id, id)).returning();
      await writeAudit(tx, req, {
        action: 'update',
        entity: 'candidate',
        entityId: id,
        summary: `updated the details of ${fullName(row)}`,
        before,
        after: row,
      });
      return row;
    });
    return maskCnic(req, after);
  });

  app.delete('/candidates/:id', manage, async (req) => {
    const { id } = idParam.parse(req.params);
    const cand = await loadCandidate(db, id);
    const [hired] = await db
      .select({ id: applications.id })
      .from(applications)
      .where(and(eq(applications.candidateId, id), isNotNull(applications.hiredSipId)));
    if (hired) throw new ConflictError('This candidate was hired; their record is kept as the employee source');
    await db.transaction(async (tx) => {
      await tx.update(candidates).set({ deletedAt: new Date() }).where(eq(candidates.id, id));
      await writeAudit(tx, req, {
        action: 'delete',
        entity: 'candidate',
        entityId: id,
        summary: `removed candidate ${fullName(cand)}`,
        before: cand,
      });
    });
    return { ok: true };
  });

  /* ---------------- Applications ---------------- */

  app.post('/candidates/:id/applications', manage, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const a = z.object(applicationFields).parse(req.body);
    const cand = await loadCandidate(db, id);
    await assertActiveUsers(db, [a.ownerRecruiterId]);
    await assertDepartment(db, a.departmentId);
    const [same] = await db
      .select({ id: applications.id })
      .from(applications)
      .where(
        and(
          eq(applications.candidateId, id),
          openApp(),
          sql`lower(${applications.positionApplied}) = lower(${a.positionApplied})`,
        ),
      );
    if (same) throw new ConflictError(`${fullName(cand)} already has an open application for ${a.positionApplied}`);
    const row = await db.transaction(async (tx) => {
      const [application] = await tx
        .insert(applications)
        .values({
          candidateId: id,
          positionApplied: a.positionApplied,
          departmentId: a.departmentId ?? null,
          applicationDate: a.applicationDate ?? todayISO(),
          priorityRank: a.priorityRank ?? null,
          ownerRecruiterId: a.ownerRecruiterId === undefined ? req.auth.userId : a.ownerRecruiterId,
          nextFollowupDate: a.nextFollowupDate ?? null,
        })
        .returning();
      await tx.insert(stageHistory).values({
        applicationId: application.id,
        fromStage: null,
        toStage: 'application_received',
        note: 'Application created',
        userId: req.auth.userId,
      });
      await writeAudit(tx, req, {
        action: 'create',
        entity: 'application',
        entityId: application.id,
        summary: `added an application from ${fullName(cand)} for ${application.positionApplied}`,
        after: application,
      });
      return application;
    });
    return reply.status(201).send(row);
  });

  app.patch('/applications/:id', manage, async (req) => {
    const { id } = idParam.parse(req.params);
    const patch = z.object(applicationFields).partial().parse(req.body);
    const { app: before, cand } = await loadApplication(db, id);
    await assertActiveUsers(db, [patch.ownerRecruiterId]);
    await assertDepartment(db, patch.departmentId);
    return db.transaction(async (tx) => {
      const [after] = await tx
        .update(applications)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(applications.id, id))
        .returning();
      await writeAudit(tx, req, {
        action: 'update',
        entity: 'application',
        entityId: id,
        summary: `updated the ${after.positionApplied} application of ${fullName(cand)}`,
        before,
        after,
      });
      if (patch.ownerRecruiterId && patch.ownerRecruiterId !== before.ownerRecruiterId && patch.ownerRecruiterId !== req.auth.userId) {
        await notify(tx, [patch.ownerRecruiterId], {
          title: 'Candidate assigned to you',
          body: `${fullName(cand)} for ${after.positionApplied}`,
          link: `/recruitment/candidates/${cand.id}`,
        });
      }
      return after;
    });
  });

  /** Move to a stage (drag on the board or "Move stage"). */
  app.post('/applications/:id/stage', manage, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = z
      .object({
        stage: z.enum(PIPELINE_STAGES),
        note: z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(1000).nullable().optional()),
        /** the stage the client saw; a mismatch means someone else moved it */
        fromStage: z.enum(PIPELINE_STAGES).optional(),
      })
      .parse(req.body);
    return db.transaction(async (tx) => {
      const { app: current, cand } = await loadApplication(tx, id, true);
      if (body.fromStage && body.fromStage !== current.currentStage) {
        throw new ConflictError(`${fullName(cand)} was moved to ${stageLabel(current.currentStage)} by someone else; refresh and try again`);
      }
      assertMoveAllowed(current, body.stage);
      const reopened = current.status === 'rejected' && body.stage !== 'offer_rejected';
      return applyStage(
        tx,
        req,
        current,
        cand,
        body.stage,
        body.note ?? (reopened ? 'Reopened' : null),
        {},
        reopened ? `reopened ${fullName(cand)} at ${stageLabel(body.stage)}` : undefined,
      );
    });
  });

  /** Reject: stage stays where it is, status becomes rejected. */
  app.post('/applications/:id/reject', manage, async (req) => {
    const { id } = idParam.parse(req.params);
    const { reason } = z
      .object({ reason: z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(1000).nullable().optional()) })
      .parse(req.body ?? {});
    return db.transaction(async (tx) => {
      const { app: current, cand } = await loadApplication(tx, id, true);
      return withOfferPath(await rejectApplication(tx, req, current, cand, reason ?? null), true);
    });
  });

  /** Hire: the one action that crosses into Employees. */
  /**
   * People hired before the signed offer letter went onto the employee record
   * by itself: put it there now, for everyone who has one and no contract.
   */
  app.post('/signed-offers/attach', manage, async (req) => {
    return db.transaction(async (tx) => {
      const hired = await tx
        .select({ sipId: applications.hiredSipId, candidateId: applications.candidateId, offer: applications.offer })
        .from(applications)
        .where(sql`${applications.hiredSipId} is not null`);
      const attached: string[] = [];
      for (const h of hired) {
        if (h.sipId && (await attachSignedOffer(tx, h.sipId, h.candidateId, h.offer?.documentId ?? null, req.auth.userId))) attached.push(h.sipId);
      }
      if (attached.length) {
        await writeAudit(tx, req, { action: 'update', entity: 'employee_document', entityId: attached[0], summary: `attached the signed offer letter as the contract for ${attached.length} hired ${attached.length === 1 ? 'person' : 'people'}: ${attached.join(', ')}` });
      }
      return { attached };
    });
  });

  app.post('/applications/:id/hire', manage, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const body = z
      .object({
        dateOfJoining: isoDate,
        departmentId: z.number().int().positive(),
        designationId: z.number().int().positive(),
        employmentStatus: z.enum(EMPLOYMENT_STATUSES),
        managerSipId: z.preprocess((v) => (v === '' ? null : v), z.string().trim().nullable().optional()),
        cnic: cnicSchema,
        /** required when hiring straight from Offer made */
        confirm: z.boolean().optional(),
      })
      .parse(req.body);

    const [dept] = await db.select().from(departments).where(eq(departments.id, body.departmentId));
    if (!dept) throw new ValidationError('Department not found');
    const [desig] = await db.select().from(designations).where(eq(designations.id, body.designationId));
    if (!desig || !desig.active) throw new ValidationError('Designation not found');
    if (body.managerSipId) {
      const [mgr] = await db.select({ status: employees.status }).from(employees).where(eq(employees.sipId, body.managerSipId));
      if (!mgr || mgr.status === 'inactive') throw new ValidationError('Manager must be a current employee');
    }

    const result = await db.transaction(async (tx) => {
      const { app: current, cand } = await loadApplication(tx, id, true);
      if (current.hiredSipId || current.status === 'hired') {
        throw new ConflictError(`${fullName(cand)} is already hired as SIP ${current.hiredSipId ?? '—'}`);
      }
      if (current.status === 'rejected') throw new ConflictError('This application was rejected; reopen it before hiring');
      if (current.currentStage === 'offer_made') {
        if (!body.confirm) throw new ValidationError('The offer is not marked accepted yet; confirm to hire anyway');
      } else if (current.currentStage !== 'offer_accepted') {
        throw new ValidationError(`Hire needs an accepted offer; ${fullName(cand)} is at ${stageLabel(current.currentStage)}`);
      }
      const cnic = body.cnic ?? cand.cnic;
      if (body.cnic && body.cnic !== cand.cnic) {
        await tx.update(candidates).set({ cnic: body.cnic }).where(eq(candidates.id, cand.id));
      }
      // the same checks as adding an employee by hand: CNIC not on another record,
      // designation belongs to the department, manager is an active employee
      await checkReferences(tx, {
        cnic,
        departmentId: body.departmentId,
        designationId: body.designationId,
        managerSipId: body.managerSipId ?? null,
      } as EmployeeInput);
      const emp = await createEmployee(
        tx,
        {
          firstName: cand.firstName,
          middleInitial: cand.middleInitial,
          lastName: cand.lastName,
          cnic,
          email: cand.email,
          phone: cand.phone,
          altPhone: cand.altPhone,
          address1: cand.address1,
          address2: cand.address2,
          city: cand.city,
          state: cand.state,
          postalCode: cand.postalCode,
          country: cand.country,
          gender: cand.gender,
          dateOfBirth: cand.dateOfBirth,
          departmentId: body.departmentId,
          designationId: body.designationId,
          managerSipId: body.managerSipId ?? null,
          employmentStatus: body.employmentStatus,
          dateOfJoining: body.dateOfJoining,
          sourceCandidateId: cand.id,
        },
        { userId: req.auth.userId, ip: req.ip },
      );
      const application = await applyStage(
        tx,
        req,
        current,
        cand,
        'hired',
        `Hired as SIP ${emp.sipId}, joining ${body.dateOfJoining}`,
        { hiredSipId: emp.sipId },
        `hired ${fullName(cand)} as ${desig.title} (SIP ${emp.sipId})`,
      );
      await tx.update(applications).set({ nextFollowupDate: null }).where(eq(applications.id, id));
      // the photo set on the candidate goes with them
      const photoCopy = cand.photoStored ? await copyUpload(tx, cand.photoStored) : null;
      if (photoCopy) await tx.update(employees).set({ photoStored: photoCopy }).where(eq(employees.sipId, emp.sipId));
      // the CV the candidate sent goes with them: a copy on the employee record
      const cv = await latestCv(tx, cand.id);
      const cvCopy = cv ? await copyUpload(tx, cv.storedName) : null;
      if (cv && cvCopy) {
        await tx.insert(employeeDocuments).values({
          sipId: emp.sipId,
          type: 'resume',
          fileName: cv.fileName,
          storedName: cvCopy,
          mimeType: cv.mimeType,
          sizeBytes: cv.sizeBytes,
          uploadedBy: req.auth.userId,
        });
      }
      // so does the CNIC they photographed when signing the offer: the newest of each side
      const idDocs = await tx
        .select()
        .from(candidateDocuments)
        .where(and(eq(candidateDocuments.candidateId, cand.id), inArray(candidateDocuments.type, ['cnic', 'cnic_back']), isNull(candidateDocuments.deletedAt)))
        .orderBy(desc(candidateDocuments.id));
      for (const type of ['cnic', 'cnic_back'] as const) {
        const doc = idDocs.find((d) => d.type === type);
        const copy = doc ? await copyUpload(tx, doc.storedName) : null;
        if (doc && copy) {
          await tx.insert(employeeDocuments).values({
            sipId: emp.sipId,
            type,
            fileName: doc.fileName,
            storedName: copy,
            mimeType: doc.mimeType,
            sizeBytes: doc.sizeBytes,
            uploadedBy: req.auth.userId,
          });
        }
      }
      // an offer with a training stipend sets the pay: the stipend for the training, then the salary
      const payRows = current.offer ? offerSalaryRows(current.offer, body.dateOfJoining, (await getSetting(tx, 'salaryComponents')).sectionA) : [];
      for (const r of payRows) {
        await tx.insert(salaryStructures).values({ sipId: emp.sipId, ...rowValues(r), createdBy: req.auth.userId });
      }
      if (payRows.length) {
        await writeAudit(tx, req, {
          action: 'create',
          entity: 'salary_structure',
          entityId: emp.sipId,
          summary: `set the pay of ${fullName(cand)} from the offer: ${payRows.map((r) => `PKR ${r.grossSalary} a month from ${r.effectiveFrom}${r.statutory ? '' : ' (training stipend)'}`).join(', then ')}`,
        });
      }
      // and the offer letter they signed online: it is the signed contract
      await attachSignedOffer(tx, emp.sipId, cand.id, current.offer?.documentId ?? null, req.auth.userId);
      const stillMissing = (await activationBlockers(tx, emp.sipId)).join(' and ');
      const recipients = await userIdsWithPermission(tx, 'employees.manage');
      await notify(tx, recipients, {
        title: stillMissing ? 'New hire waiting for documents' : 'New hire ready to activate',
        body: `${fullName(cand)} joins ${body.dateOfJoining} as ${desig.title}, ${dept.name}. ${stillMissing ? `Still missing: ${stillMissing}.` : 'The CNIC copy and the signed offer letter are on file.'}`,
        link: `/employees/${emp.sipId}`,
      });
      return { sipId: emp.sipId, employee: emp, application };
    });
    return reply.status(201).send(result);
  });

  /* ---------------- Interviews ---------------- */

  app.get('/interviews', view, async (req) => {
    const q = z
      .object({
        scope: z.enum(['upcoming', 'past', 'all']).default('upcoming'),
        candidateId: z.coerce.number().int().optional(),
        applicationId: z.coerce.number().int().optional(),
        interviewerId: z.coerce.number().int().optional(),
        mode: z.enum(INTERVIEW_MODES).optional(),
        outcome: z.enum([...INTERVIEW_OUTCOMES, 'none']).optional(),
        search: z.string().trim().optional(),
        from: isoDate.optional(),
        to: isoDate.optional(),
      })
      .parse(req.query);
    const p = paginationSchema.parse(req.query);
    const now = new Date();
    const conds: Array<SQL | undefined> = [isNull(candidates.deletedAt)];
    if (q.scope === 'upcoming') conds.push(gte(interviews.scheduledAt, now));
    if (q.scope === 'past') conds.push(lt(interviews.scheduledAt, now));
    if (q.candidateId) conds.push(eq(candidates.id, q.candidateId));
    if (q.applicationId) conds.push(eq(interviews.applicationId, q.applicationId));
    if (q.interviewerId) conds.push(sql`${q.interviewerId} = any(${interviews.interviewerIds})`);
    if (q.mode) conds.push(eq(interviews.mode, q.mode));
    if (q.outcome === 'none') conds.push(isNull(interviews.outcome));
    else if (q.outcome) conds.push(eq(interviews.outcome, q.outcome));
    if (q.search) conds.push(or(ilike(candidateNameSql, `%${q.search}%`), ilike(applications.positionApplied, `%${q.search}%`)));
    if (q.from) conds.push(sql`(${interviews.scheduledAt} at time zone ${config.TZ_BUSINESS})::date >= ${q.from}`);
    if (q.to) conds.push(sql`(${interviews.scheduledAt} at time zone ${config.TZ_BUSINESS})::date <= ${q.to}`);
    const where = and(...conds);

    const rows = await db
      .select({
        id: interviews.id,
        applicationId: interviews.applicationId,
        candidateId: candidates.id,
        candidateName: candidateNameSql,
        positionApplied: applications.positionApplied,
        stage: applications.currentStage,
        scheduledAt: interviews.scheduledAt,
        mode: interviews.mode,
        interviewerIds: interviews.interviewerIds,
        outcome: interviews.outcome,
        rating: interviews.rating,
        feedbackNotes: interviews.feedbackNotes,
        followupAction: interviews.followupAction,
        evaluation: interviews.evaluation,
        decision: interviews.decision,
        status: applications.status,
        candidatePhone: candidates.phone,
        // the newest CV on the candidate, for a one-click open from the list
        cvId: sql<number | null>`(select max(d.id) from candidate_documents d where d.candidate_id = ${candidates.id} and d.type = 'resume' and d.deleted_at is null)`,
      })
      .from(interviews)
      .innerJoin(applications, eq(interviews.applicationId, applications.id))
      .innerJoin(candidates, eq(applications.candidateId, candidates.id))
      .where(where)
      .orderBy(q.scope === 'upcoming' ? asc(interviews.scheduledAt) : desc(interviews.scheduledAt))
      .limit(p.pageSize)
      .offset(offsetOf(p));
    const [{ n }] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(interviews)
      .innerJoin(applications, eq(interviews.applicationId, applications.id))
      .innerJoin(candidates, eq(applications.candidateId, candidates.id))
      .where(where);
    const names = await userNames(db, rows.flatMap((r) => r.interviewerIds));
    return {
      data: rows.map((r) => ({
        ...r,
        interviewers: r.interviewerIds.map((uid) => ({ id: uid, name: names.get(uid) ?? 'Unknown user' })),
      })),
      meta: pageMeta(p, n),
    };
  });

  app.post('/interviews', manage, async (req, reply) => {
    const body = z
      .object({
        applicationId: z.number().int().positive(),
        scheduledAt: z.coerce.date({ invalid_type_error: 'must be a date and time' }),
        mode: z.enum(INTERVIEW_MODES),
        interviewerIds: z.array(z.number().int().positive()).min(1, 'pick at least one interviewer').max(10),
        note: z.string().trim().max(1000).optional(),
      })
      .parse(req.body);
    if (Number.isNaN(body.scheduledAt.getTime())) throw new ValidationError('scheduledAt: must be a date and time');
    await assertActiveUsers(db, body.interviewerIds);
    const result = await db.transaction(async (tx) => {
      const { app: current, cand } = await loadApplication(tx, body.applicationId, true);
      if (CLOSED_STATUSES.includes(current.status)) {
        throw new ConflictError(`This application is ${current.status}; reopen it before scheduling an interview`);
      }
      const [iv] = await tx
        .insert(interviews)
        .values({
          applicationId: current.id,
          scheduledAt: body.scheduledAt,
          mode: body.mode,
          interviewerIds: [...new Set(body.interviewerIds)],
          createdBy: req.auth.userId,
        })
        .returning();
      const when = fmtWhen.format(body.scheduledAt);
      await writeAudit(tx, req, {
        action: 'create',
        entity: 'interview',
        entityId: iv.id,
        summary: `scheduled a ${stageLabel(body.mode).toLowerCase()} interview with ${fullName(cand)} for ${when}`,
        after: iv,
      });
      let application = current;
      if (current.currentStage === 'application_received' || current.currentStage === 'screening') {
        application = await applyStage(tx, req, current, cand, 'interview_scheduled', body.note || `Interview on ${when}`);
      }
      await notify(tx, iv.interviewerIds.filter((uid) => uid !== req.auth.userId), {
        title: 'Interview scheduled',
        body: `${fullName(cand)} for ${current.positionApplied}, ${when} (${stageLabel(body.mode).toLowerCase()})`,
        link: `/recruitment/candidates/${cand.id}`,
      });
      return { interview: iv, application };
    });
    return reply.status(201).send(result);
  });

  /**
   * Reschedule, change panel, or record the outcome. A recruiter can do all
   * of it; an interviewer on the panel can record the outcome of their own
   * interview and, with it, the salary to offer.
   */
  app.patch('/interviews/:id', view, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = z
      .object({
        scheduledAt: z.coerce.date().optional(),
        mode: z.enum(INTERVIEW_MODES).optional(),
        interviewerIds: z.array(z.number().int().positive()).min(1).max(10).optional(),
        outcome: z.enum(INTERVIEW_OUTCOMES).nullable().optional(),
        rating: z.number().int().min(1).max(5).nullable().optional(),
        feedbackNotes: z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(4000).nullable().optional()),
        followupAction: z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(500).nullable().optional()),
        /** with the outcome: make the offer and move the application to Offer made */
        offer: z.object(offerFields).optional(),
        /** with the outcome: the candidate is not selected; closes the application and tells HR */
        reject: z.object({ reason: z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(1000).nullable().optional()) }).optional(),
        /** the interviewer's scores, each 1 to 5, with strengths and concerns */
        evaluation: z
          .object({
            scores: z.object(Object.fromEntries(EVALUATION_CRITERIA.map((k) => [k, z.number().int().min(1).max(5).optional()]))),
            strengths: z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(2000).nullable().optional()),
            concerns: z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(2000).nullable().optional()),
          })
          .optional(),
        /**
         * The recruitment decision. 'selected' makes the offer at the proposed
         * salary; 'rejected' closes the application; the others are only recorded.
         */
        decision: z
          .object({
            status: z.enum(DECISION_STATUSES),
            date: optDate,
            reason: z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(1000).nullable().optional()),
            proposedSalary: offerFields.amount.nullable().optional(),
            joiningDate: optDate,
            trainingStart: optDate,
            trainingEnd: optDate,
            stipend: offerFields.stipend,
            nextStep: z.enum(DECISION_NEXT_STEPS).nullable().optional(),
          })
          .optional(),
      })
      .parse(req.body);
    if (body.decision?.status === 'selected') {
      if (!body.decision.proposedSalary) throw new ValidationError('Enter the proposed salary for a selected candidate');
      const d = body.decision;
      if (d.trainingEnd && !d.trainingStart) throw new ValidationError('Enter the training start date as well');
      if (d.stipend && !d.trainingStart) throw new ValidationError('Enter the training dates the stipend is paid for');
      if (d.trainingStart && d.trainingEnd && d.trainingEnd < d.trainingStart) throw new ValidationError('The training cannot end before it starts');
      // no training dates here keeps what HR already set on the offer; HR clears them on the offer itself
      body.offer = {
        amount: body.decision.proposedSalary,
        joiningDate: d.joiningDate ?? null,
        ...(d.trainingStart ? { trainingStart: d.trainingStart, trainingEnd: d.trainingEnd ?? null, stipend: d.stipend ?? null } : {}),
      };
    }
    if (body.decision?.status === 'rejected') body.reject = { reason: body.decision.reason ?? null };
    if (body.offer && body.reject) throw new ValidationError('Choose one: make an offer or reject');
    if (body.interviewerIds) await assertActiveUsers(db, body.interviewerIds);
    return db.transaction(async (tx) => {
      const [before] = await tx.select().from(interviews).where(eq(interviews.id, id)).for('update');
      if (!before) throw new NotFoundError('Interview not found');
      if (!can(req.auth, 'recruitment.manage')) {
        if (!before.interviewerIds.includes(req.auth.userId)) throw new ForbiddenError('You are not an interviewer on this interview');
        if (body.scheduledAt || body.mode || body.interviewerIds) throw new ForbiddenError('Only a recruiter can reschedule an interview or change its panel');
      }
      const { app: current, cand } = await loadApplication(tx, before.applicationId, true);
      const { offer: offerInput, reject: rejectInput, evaluation, decision: decided, ...patch } = body;
      const decision = decided
        ? {
            status: decided.status,
            date: decided.date ?? todayISO(),
            reason: decided.reason ?? null,
            proposedSalary: decided.status === 'selected' ? (decided.proposedSalary ?? null) : null,
            joiningDate: decided.status === 'selected' ? (decided.joiningDate ?? null) : null,
            trainingStart: decided.status === 'selected' ? (decided.trainingStart ?? null) : null,
            trainingEnd: decided.status === 'selected' && decided.trainingStart ? (decided.trainingEnd ?? null) : null,
            stipend: decided.status === 'selected' && decided.trainingStart ? (decided.stipend ?? null) : null,
            nextStep: decided.nextStep ?? null,
            by: req.auth.userId,
            byName: req.auth.name ?? null,
          }
        : undefined;
      const [after] = await tx
        .update(interviews)
        .set({
          ...patch,
          interviewerIds: body.interviewerIds ? [...new Set(body.interviewerIds)] : undefined,
          evaluation: evaluation ? { scores: evaluation.scores, strengths: evaluation.strengths ?? null, concerns: evaluation.concerns ?? null } : undefined,
          decision,
        })
        .where(eq(interviews.id, id))
        .returning();
      const recording = body.outcome != null && before.outcome == null;
      await writeAudit(tx, req, {
        action: recording ? 'record_outcome' : 'update',
        entity: 'interview',
        entityId: id,
        summary: recording
          ? `recorded a ${body.outcome} interview outcome for ${fullName(cand)}${after.rating ? `, rated ${after.rating} of 5` : ''}`
          : `updated the interview with ${fullName(cand)}`,
        before,
        after,
      });
      let application = current;
      if (after.outcome && current.currentStage === 'interview_scheduled' && current.status !== 'rejected') {
        application = await applyStage(tx, req, current, cand, 'interview_completed', `Outcome: ${after.outcome}`);
      }
      // saving the evaluation again with the same figures must not touch an offer already out
      const sameOffer =
        !!application.offer &&
        application.offer.amount === offerInput?.amount &&
        (application.offer.joiningDate ?? null) === (offerInput?.joiningDate ?? null) &&
        (offerInput?.trainingStart === undefined ||
          ((application.offer.trainingStart ?? null) === (offerInput.trainingStart ?? null) &&
            (application.offer.trainingEnd ?? null) === (offerInput.trainingEnd ?? null) &&
            (application.offer.stipend ?? null) === (offerInput.stipend ?? null)));
      if (offerInput && !sameOffer) application = await makeOffer(tx, req, application, cand, offerInput);
      if (rejectInput && application.status !== 'rejected') {
        application = await rejectApplication(tx, req, application, cand, rejectInput.reason ?? null);
        // HR sends the candidate the news; the interviewer only decides
        const who = await userIdsWithPermission(tx, 'recruitment.manage');
        await notify(
          tx,
          [...who, current.ownerRecruiterId].filter((uid) => uid !== req.auth.userId),
          {
            title: `Rejected after interview: ${fullName(cand)}`,
            body: `${current.positionApplied}${rejectInput.reason ? `, ${rejectInput.reason}` : ''}. Rejected by ${req.auth.name}. Copy the message and let the candidate know.`,
            link: `/recruitment/candidates/${cand.id}`,
          },
        );
      }
      const added = (body.interviewerIds ?? []).filter((uid) => !before.interviewerIds.includes(uid) && uid !== req.auth.userId);
      const moved = body.scheduledAt && body.scheduledAt.getTime() !== before.scheduledAt.getTime();
      if (added.length || moved) {
        await notify(tx, moved ? after.interviewerIds.filter((u) => u !== req.auth.userId) : added, {
          title: moved ? 'Interview rescheduled' : 'Interview scheduled',
          body: `${fullName(cand)} for ${current.positionApplied}, ${fmtWhen.format(after.scheduledAt)}`,
          link: `/recruitment/candidates/${cand.id}`,
        });
      }
      return { interview: after, application: withOfferPath(application, can(req.auth, 'recruitment.manage')) };
    });
  });

  /* ---------------- Communications and follow-ups ---------------- */

  app.get('/candidates/:id/communications', view, async (req) => {
    const { id } = idParam.parse(req.params);
    await loadCandidate(db, id);
    const rows = await db
      .select({
        id: communications.id,
        channel: communications.channel,
        direction: communications.direction,
        subject: communications.subject,
        summary: communications.summary,
        occurredAt: communications.occurredAt,
        nextFollowupDate: communications.nextFollowupDate,
        userName: users.name,
      })
      .from(communications)
      .leftJoin(users, eq(communications.userId, users.id))
      .where(eq(communications.candidateId, id))
      .orderBy(desc(communications.occurredAt), desc(communications.id));
    return { data: rows };
  });

  app.post('/candidates/:id/communications', manage, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const body = z
      .object({
        channel: z.enum(COMM_CHANNELS),
        direction: z.enum(COMM_DIRECTIONS),
        subject: z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(200).nullable().optional()),
        summary: z.preprocess((v) => (v === '' ? null : v), z.string().trim().max(4000).nullable().optional()),
        occurredAt: z.coerce.date().optional(),
        /** sets the application's next follow-up; null clears it, omitted leaves it */
        nextFollowupDate: optDate,
        applicationId: z.number().int().positive().optional(),
      })
      .parse(req.body);
    if (!body.subject && !body.summary) throw new ValidationError('Add a subject or a summary of the contact');
    if (body.nextFollowupDate && body.nextFollowupDate < todayISO()) throw new ValidationError('The next follow-up cannot be in the past');
    const cand = await loadCandidate(db, id);
    const result = await db.transaction(async (tx) => {
      let target: typeof applications.$inferSelect | undefined;
      if (body.applicationId) {
        [target] = await tx.select().from(applications).where(and(eq(applications.id, body.applicationId), eq(applications.candidateId, id)));
        if (!target) throw new ValidationError('That application belongs to a different candidate');
      } else {
        [target] = await tx
          .select()
          .from(applications)
          .where(and(eq(applications.candidateId, id), openApp()))
          .orderBy(desc(applications.id))
          .limit(1);
      }
      const [row] = await tx
        .insert(communications)
        .values({
          candidateId: id,
          channel: body.channel,
          direction: body.direction,
          subject: body.subject ?? null,
          summary: body.summary ?? null,
          occurredAt: body.occurredAt ?? new Date(),
          nextFollowupDate: body.nextFollowupDate ?? null,
          userId: req.auth.userId,
        })
        .returning();
      if (target && body.nextFollowupDate !== undefined) {
        await tx
          .update(applications)
          .set({ nextFollowupDate: body.nextFollowupDate, updatedAt: new Date() })
          .where(eq(applications.id, target.id));
      }
      const channel = body.channel === 'whatsapp' ? 'WhatsApp message' : body.channel === 'call' ? 'call' : 'email';
      await writeAudit(tx, req, {
        action: 'create',
        entity: 'communication',
        entityId: row.id,
        summary: `logged ${body.direction === 'inbound' ? 'an inbound' : 'an outbound'} ${channel} with ${fullName(cand)}`,
        after: row,
      });
      return { communication: row, applicationId: target?.id ?? null };
    });
    return reply.status(201).send(result);
  });

  /** Open applications with a follow-up due today or overdue (scope=due), or all scheduled (scope=all). */
  app.get('/followups', view, async (req) => {
    const q = z
      .object({ scope: z.enum(['due', 'all']).default('due'), ownerId: z.coerce.number().int().optional(), mine: z.coerce.boolean().optional() })
      .parse(req.query);
    const today = todayISO();
    const rows = await db
      .select({
        applicationId: applications.id,
        candidateId: candidates.id,
        name: candidateNameSql,
        positionApplied: applications.positionApplied,
        stage: applications.currentStage,
        nextFollowupDate: applications.nextFollowupDate,
        ownerId: owner.id,
        ownerName: owner.name,
        lastContactAt: sql<Date | null>`(select max(c.occurred_at) from communications c where c.candidate_id = ${candidates.id})`.mapWith(communications.occurredAt),
      })
      .from(applications)
      .innerJoin(candidates, eq(applications.candidateId, candidates.id))
      .leftJoin(owner, eq(applications.ownerRecruiterId, owner.id))
      .where(
        and(
          isNull(candidates.deletedAt),
          openApp(),
          isNotNull(applications.nextFollowupDate),
          q.scope === 'due' ? lte(applications.nextFollowupDate, today) : undefined,
          q.ownerId ? eq(applications.ownerRecruiterId, q.ownerId) : undefined,
          q.mine ? eq(applications.ownerRecruiterId, req.auth.userId) : undefined,
        ),
      )
      .orderBy(asc(applications.nextFollowupDate));
    return {
      today,
      data: rows.map((r) => ({ ...r, overdue: (r.nextFollowupDate ?? today) < today, dueToday: r.nextFollowupDate === today })),
    };
  });
}

/**
 * Copies the offer letter a candidate signed online onto their employee record
 * as the signed contract. Does nothing when the record already has a contract
 * or the candidate signed nothing. True when a copy was made.
 */
async function attachSignedOffer(tx: Tx, sipId: string, candidateId: number, documentId: number | null, userId: number): Promise<boolean> {
  const [has] = await tx
    .select({ id: employeeDocuments.id })
    .from(employeeDocuments)
    .where(and(eq(employeeDocuments.sipId, sipId), eq(employeeDocuments.type, 'contract'), isNull(employeeDocuments.deletedAt)))
    .limit(1);
  if (has) return false;
  const letters = await tx
    .select()
    .from(candidateDocuments)
    .where(and(eq(candidateDocuments.candidateId, candidateId), eq(candidateDocuments.type, 'offer_letter'), isNull(candidateDocuments.deletedAt)))
    .orderBy(desc(candidateDocuments.id));
  // the letter the accepted offer points at, else the newest one
  const doc = letters.find((d) => d.id === documentId) ?? letters[0];
  const copy = doc ? await copyUpload(tx, doc.storedName) : null;
  if (!doc || !copy) return false;
  await tx.insert(employeeDocuments).values({
    sipId,
    type: 'contract',
    fileName: doc.fileName,
    storedName: copy,
    mimeType: doc.mimeType,
    sizeBytes: doc.sizeBytes,
    uploadedBy: userId,
  });
  return true;
}
