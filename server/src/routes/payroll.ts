/**
 * Payroll & salary engine: runs, payslips, salary structures, loans and
 * advances, payroll rules, and self-service payslips.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, asc, count, desc, eq, gt, ilike, inArray, lte, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db, runInCompany, type DbOrTx } from '../db/client.js';
import {
  departments,
  designations,
  employees,
  loansAdvances,
  payrollRuns,
  payslipLines,
  payslips,
  salaryStructures,
} from '../db/schema.js';
import { can, requirePermission, requireSelf } from '../auth/plugin.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../lib/errors.js';
import { notify, writeAudit } from '../lib/audit.js';
import { isISODate, isMonth, monthBounds, todayISO } from '../lib/dates.js';
import { sendCsv, toCsv } from '../lib/csv.js';
import { offsetOf, pageMeta, paginationSchema } from '../lib/pagination.js';
import { employeeNameSql, fullName, userIdForSip } from '../services/people.js';
import { getSetting, setSetting, type PayrollSettings } from '../services/settings.js';
import { logoDataUrl } from '../services/logo.js';
import { A_COMPONENTS, AUTO_C_COMPONENTS, overtimePay, withStandardLines } from '../services/payrollEngine.js';
import { BASIC_KEY, componentsOf, keyOf, legacyColumns, sectionAProblems, splitGross, type StructureComponent } from '../services/salaryComponents.js';
import { ROLE_COMPONENT } from '../services/incentives.js';
import { saleBreakdown, salesCounts } from '../services/sales.js';
import { columnOf, labelOf, REPORT_COLUMNS, type ReportColumn } from '../services/attendanceReport.js';
import { buildDays } from './attendance.js';
import { sales } from '../db/schema.js';
import { renderPayslipsPdf } from '../services/payslipPdf.js';
import type { FastifyReply } from 'fastify';

function sendPdf(reply: FastifyReply, filename: string, pdf: Buffer, download: boolean): FastifyReply {
  return reply
    .header('content-type', 'application/pdf')
    .header('content-length', pdf.length)
    .header('content-disposition', `${download ? 'attachment' : 'inline'}; filename="${filename.replace(/[^\w.-]/g, '_')}"`)
    .header('cache-control', 'private, no-store')
    .send(pdf);
}
import {
  approveRun,
  computeAndSave,
  returnRunLeave,
  computeRun,
  createRun,
  markRunPaid,
  runOut,
  dateLabel,
  loadContext,
  loanPosition,
  monthLabel,
  pkr,
  rebalanceLoans,
  runTotals,
  type PayslipSnapshot,
} from '../services/payrollService.js';

const idParam = z.object({ id: z.coerce.number().int().positive() });
const sipParam = z.object({ sipId: z.string().trim().min(1).max(40) });
const isoDate = z.string().refine(isISODate, 'Use a YYYY-MM-DD date');
const money = z.number().int().min(0).max(100_000_000);

type Run = typeof payrollRuns.$inferSelect;

const actorOf = (req: FastifyRequest) => ({ userId: req.auth.userId, ip: req.ip });

async function getRun(tx: DbOrTx, id: number, lock = false): Promise<Run> {
  const q = tx.select().from(payrollRuns).where(eq(payrollRuns.id, id));
  const [run] = lock ? await q.for('update') : await q;
  if (!run) throw new NotFoundError('Payroll run not found');
  return run;
}

function assertDraft(run: Run): void {
  if (run.status !== 'draft') throw new ConflictError(`The ${monthLabel(run.periodMonth)} run is ${run.status} and cannot be changed`);
}

/** Last four characters only, for viewers without employees.sensitive. */
function mask(v: string | null): string | null {
  if (!v) return v;
  return v.length <= 4 ? '••••' : `•••• ${v.slice(-4)}`;
}

/** Full payslip for display. Access has been checked by the caller. */
async function payslipDetail(req: FastifyRequest, id: number) {
  const [row] = await db
    .select({ p: payslips, run: payrollRuns })
    .from(payslips)
    .innerJoin(payrollRuns, eq(payslips.runId, payrollRuns.id))
    .where(eq(payslips.id, id));
  if (!row) throw new NotFoundError('Payslip not found');
  const own = req.auth.sipId === row.p.sipId;
  if (!can(req.auth, 'payroll.view')) {
    if (!own) throw new ForbiddenError('You cannot view this payslip');
    if (row.run.status === 'draft') throw new NotFoundError('Payslip not found');
  }
  const lines = await db
    .select()
    .from(payslipLines)
    .where(eq(payslipLines.payslipId, id))
    .orderBy(asc(payslipLines.section), asc(payslipLines.isManual), asc(payslipLines.sortOrder), asc(payslipLines.id));
  const snap = row.p.snapshot as PayslipSnapshot;
  const sensitive = own || can(req.auth, 'employees.sensitive');
  const company = await getSetting(db, 'company');
  return {
    id: row.p.id,
    runId: row.run.id,
    periodMonth: row.run.periodMonth,
    runStatus: row.run.status,
    paidAt: row.run.paidAt,
    sipId: row.p.sipId,
    company: company.name,
    /** the company logo as a data URL, or null; drawn at the top of the payslip */
    logo: await logoDataUrl(db),
    name: snap.name,
    departmentName: snap.departmentName,
    designationTitle: snap.designationTitle,
    employmentStatus: snap.employmentStatus,
    dateOfJoining: snap.dateOfJoining,
    bankName: snap.bankName,
    accountNo: sensitive ? snap.accountNo : mask(snap.accountNo),
    cnic: sensitive ? snap.cnic : null,
    basis: snap.basis,
    daysOfMonth: snap.daysOfMonth,
    calendarDays: snap.calendarDays,
    workingDays: snap.workingDays,
    periods: snap.periods,
    warnings: snap.warnings ?? [],
    loan: snap.loan ?? null,
    sales: snap.sales ?? null,
    rewards: snap.rewards ?? [],
    currentSalaryDays: row.p.currentSalaryDays,
    newSalaryDays: row.p.newSalaryDays,
    notJoinedDays: row.p.notJoinedDays,
    unpaidDays: row.p.unpaidDays,
    grossA: row.p.grossA,
    totalAdditionsB: row.p.totalAdditionsB,
    totalDeductionsC: row.p.totalDeductionsC,
    netTotal: row.p.netTotal,
    computedAt: row.p.computedAt,
    lines: lines.map((l) => ({ id: l.id, section: l.section, component: l.component, amount: l.amount, isManual: l.isManual })),
    // every standard line, also the ones at zero: what the payslip page and the PDF list
    fullLines: withStandardLines(lines),
    attendance: snap.attendance ?? null,
    leaveUsed: snap.leaveUsed ?? [],
    tax: {
      taxable: snap.taxable ?? null,
      medicalExempt: snap.medicalExempt ?? 0,
      withheld: lines.filter((l) => l.section === 'C' && l.component === 'Withholding tax').reduce((n, l) => n + l.amount, 0),
      working: snap.taxWorking ?? null,
    },
  };
}

const payslipListCols = {
  id: payslips.id,
  runId: payslips.runId,
  periodMonth: payrollRuns.periodMonth,
  runStatus: payrollRuns.status,
  grossA: payslips.grossA,
  totalAdditionsB: payslips.totalAdditionsB,
  totalDeductionsC: payslips.totalDeductionsC,
  netTotal: payslips.netTotal,
  unpaidDays: payslips.unpaidDays,
  paidAt: payrollRuns.paidAt,
};

const structureCols = {
  id: salaryStructures.id,
  sipId: salaryStructures.sipId,
  effectiveFrom: salaryStructures.effectiveFrom,
  basicSalary: salaryStructures.basicSalary,
  houseRent: salaryStructures.houseRent,
  medicalAllowance: salaryStructures.medicalAllowance,
  petrolAllowance: salaryStructures.petrolAllowance,
  otherAllowance: salaryStructures.otherAllowance,
  grossSalary: salaryStructures.grossSalary,
  components: salaryStructures.components,
  pfApplicable: salaryStructures.pfApplicable,
  eobiApplicable: salaryStructures.eobiApplicable,
  whtApplicable: salaryStructures.whtApplicable,
  note: salaryStructures.note,
  createdAt: salaryStructures.createdAt,
};

async function structureHistory(sipId: string) {
  const today = todayISO();
  const rows = await db.select(structureCols).from(salaryStructures).where(eq(salaryStructures.sipId, sipId)).orderBy(desc(salaryStructures.effectiveFrom));
  const current = rows.find((r) => r.effectiveFrom <= today) ?? null;
  return {
    current,
    history: rows.map((r) => ({ ...r, isCurrent: r.id === current?.id, isFuture: r.effectiveFrom > today })),
  };
}

async function getEmployee(sipId: string) {
  const [emp] = await db
    .select({
      sipId: employees.sipId,
      name: employeeNameSql,
      status: employees.status,
      dateOfJoining: employees.dateOfJoining,
      departmentName: departments.name,
      designationTitle: designations.title,
    })
    .from(employees)
    .leftJoin(departments, eq(employees.departmentId, departments.id))
    .leftJoin(designations, eq(employees.designationId, designations.id))
    .where(eq(employees.sipId, sipId));
  if (!emp) throw new NotFoundError('Employee not found');
  return emp;
}

const settingsSchema = z
  .object({
    pfPercentOfBasic: z.number().min(0).max(100),
    eobiEmployeeAmount: z.number().int().min(0).max(1_000_000),
    whtSlabs: z
      .array(
        z.object({
          from: z.number().int().min(0),
          to: z.number().int().min(0).nullable(),
          fixed: z.number().int().min(0),
          rate: z.number().min(0).max(100),
        }),
      )
      .min(1)
      .max(20),
    prorationBasis: z.enum(['calendar', 'working']),
    taxMethod: z.enum(['yearly', 'monthly']).default('yearly'),
    medicalExemptPercentOfBasic: z.number().min(0).max(100).default(10),
    attendance: z
      .object({
        enabled: z.boolean(),
        absentDays: z.number().min(0).max(5),
        halfDayDays: z.number().min(0).max(5),
        latesPerCut: z.number().int().min(0).max(31),
        lateCutDays: z.number().min(0).max(5),
        useLeaveFirst: z.boolean().default(true),
        leaveDaysPerMonth: z.number().min(0).max(31).multipleOf(0.5).nullish(),
        earlyLeftDays: z.number().min(0).max(5).optional(),
        adjustmentDays: z.number().min(0).max(31).multipleOf(0.25).nullish(),
        countLeaveDays: z.boolean().optional(),
        ignorePartBelow: z.number().min(0).max(1).nullish(),
      })
      .default({ enabled: false, absentDays: 1, halfDayDays: 0.5, latesPerCut: 3, lateCutDays: 1, useLeaveFirst: true }),
    overtime: z
      .object({ multiplier: z.number().min(1).max(5), hoursPerDay: z.number().min(1).max(24), base: z.enum(['gross', 'basic']) })
      .default({ multiplier: 2, hoursPerDay: 8, base: 'gross' }),
  })
  .superRefine((s, ctx) => {
    const slabs = s.whtSlabs;
    if (slabs[0].from !== 0) ctx.addIssue({ code: 'custom', path: ['whtSlabs', 0, 'from'], message: 'The first slab must start at 0' });
    slabs.forEach((sl, i) => {
      if (sl.to !== null && sl.to <= sl.from) ctx.addIssue({ code: 'custom', path: ['whtSlabs', i, 'to'], message: `Slab ${i + 1} must end above where it starts` });
      if (i > 0 && slabs[i - 1].to !== sl.from)
        ctx.addIssue({ code: 'custom', path: ['whtSlabs', i, 'from'], message: `Slab ${i + 1} must start where slab ${i} ends` });
      if (sl.to === null && i !== slabs.length - 1) ctx.addIssue({ code: 'custom', path: ['whtSlabs', i, 'to'], message: 'Only the last slab can be open-ended' });
    });
    if (slabs[slabs.length - 1].to !== null) ctx.addIssue({ code: 'custom', path: ['whtSlabs'], message: 'The last slab must be open-ended' });
  });

/**
 * The pay a new salary row holds, from whichever the caller gave: a gross
 * (split by the section A percentages), components, or the five fixed amounts.
 */
async function payOf(
  tx: DbOrTx,
  body: {
    grossSalary?: number;
    components?: Array<{ key?: string; name: string; amount: number }>;
    basicSalary?: number;
    houseRent: number;
    medicalAllowance: number;
    petrolAllowance: number;
    otherAllowance: number;
  },
) {
  let comps: StructureComponent[] | null = null;
  if (body.components) {
    const setup = (await getSetting(tx, 'salaryComponents')).sectionA;
    const seen = new Set<string>();
    comps = body.components.map((c) => {
      const known = setup.find((x) => x.name.toLowerCase() === c.name.toLowerCase());
      let key = c.key || known?.key || keyOf(c.name);
      if (c.name.toLowerCase() === 'basic') key = BASIC_KEY;
      if (seen.has(key)) throw new ValidationError(c.name + ' is in the list twice');
      seen.add(key);
      return { key, name: key === BASIC_KEY ? 'Basic' : c.name, amount: c.amount };
    });
    if (body.grossSalary !== undefined && comps.reduce((n, c) => n + c.amount, 0) !== body.grossSalary) {
      throw new ValidationError('The components do not add up to the gross salary');
    }
  } else if (body.grossSalary !== undefined && body.basicSalary === undefined) {
    comps = splitGross(body.grossSalary, (await getSetting(tx, 'salaryComponents')).sectionA);
  }
  if (comps) {
    const basic = comps.find((c) => c.key === BASIC_KEY);
    if (!basic || basic.amount <= 0) throw new ValidationError('Basic salary must be above 0');
    const kept = comps.filter((c) => c.amount > 0 || c.key === BASIC_KEY);
    return { ...legacyColumns(kept), grossSalary: kept.reduce((n, c) => n + c.amount, 0), components: kept };
  }
  if (!body.basicSalary || body.basicSalary <= 0) throw new ValidationError('Basic salary must be above 0');
  const legacy = {
    basicSalary: body.basicSalary,
    houseRent: body.houseRent,
    medicalAllowance: body.medicalAllowance,
    petrolAllowance: body.petrolAllowance,
    otherAllowance: body.otherAllowance,
  };
  return { ...legacy, grossSalary: Object.values(legacy).reduce((n, x) => n + x, 0), components: null };
}

export async function payrollRoutes(app: FastifyInstance): Promise<void> {
  const view = { preHandler: requirePermission('payroll.view') };
  const manage = { preHandler: requirePermission('payroll.manage') };
  const approve = { preHandler: requirePermission('payroll.approve') };

  /* ---------------------------------------------------------------- */
  /* Runs                                                               */
  /* ---------------------------------------------------------------- */

  app.get('/runs', view, async () => {
    const runs = await db.select().from(payrollRuns).orderBy(desc(payrollRuns.periodMonth));
    const totals = await runTotals(db, runs.map((r) => r.id));
    return { data: runs.map((r) => runOut(r, totals.get(r.id))) };
  });

  app.post('/runs', manage, async (req, reply) => {
    const body = z.object({ month: z.string().refine(isMonth, 'Use a YYYY-MM month'), notes: z.string().trim().max(500).optional() }).parse(req.body);
    const out = await db.transaction((tx) => createRun(tx, body.month, actorOf(req), body.notes));
    return reply.status(201).send(out);
  });

  app.get('/runs/:id', view, async (req) => {
    const { id } = idParam.parse(req.params);
    const run = await getRun(db, id);
    const totals = await runTotals(db, [id]);
    const rows = await db
      .select({
        id: payslips.id,
        sipId: payslips.sipId,
        snapshot: payslips.snapshot,
        currentSalaryDays: payslips.currentSalaryDays,
        newSalaryDays: payslips.newSalaryDays,
        notJoinedDays: payslips.notJoinedDays,
        unpaidDays: payslips.unpaidDays,
        grossA: payslips.grossA,
        totalAdditionsB: payslips.totalAdditionsB,
        totalDeductionsC: payslips.totalDeductionsC,
        netTotal: payslips.netTotal,
      })
      .from(payslips)
      .where(eq(payslips.runId, id));
    const comp = await db
      .select({ section: payslipLines.section, component: payslipLines.component, amount: sql<number>`sum(${payslipLines.amount})::int` })
      .from(payslipLines)
      .innerJoin(payslips, eq(payslipLines.payslipId, payslips.id))
      .where(eq(payslips.runId, id))
      .groupBy(payslipLines.section, payslipLines.component);
    const order = (s: string, c: string) => {
      const list: readonly string[] = s === 'A' ? A_COMPONENTS : s === 'C' ? AUTO_C_COMPONENTS : Object.values(ROLE_COMPONENT);
      const i = list.indexOf(c);
      return i === -1 ? 100 : i;
    };
    const ledger = (['A', 'B', 'C'] as const).map((section) => ({
      section,
      lines: comp
        .filter((c) => c.section === section)
        .sort((a, b) => order(section, a.component) - order(section, b.component) || b.amount - a.amount)
        .map((c) => ({ component: c.component, amount: c.amount })),
    }));
    const payslipRows = rows
      .map((r) => {
        const s = r.snapshot as PayslipSnapshot;
        return {
          id: r.id,
          sipId: r.sipId,
          name: s.name,
          departmentName: s.departmentName,
          designationTitle: s.designationTitle,
          paidDays: r.currentSalaryDays + r.newSalaryDays,
          hasIncrement: (s.periods?.length ?? 0) > 1,
          notJoinedDays: r.notJoinedDays,
          unpaidDays: r.unpaidDays,
          grossA: r.grossA,
          totalAdditionsB: r.totalAdditionsB,
          totalDeductionsC: r.totalDeductionsC,
          netTotal: r.netTotal,
          warnings: s.warnings ?? [],
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    return { run: runOut(run, totals.get(id)), ledger, payslips: payslipRows };
  });

  app.post('/runs/:id/recompute', manage, async (req) => {
    const { id } = idParam.parse(req.params);
    return db.transaction(async (tx) => {
      const run = await getRun(tx, id, true);
      assertDraft(run);
      const result = await computeRun(tx, run);
      await writeAudit(tx, req, {
        action: 'recompute',
        entity: 'payroll_run',
        entityId: id,
        summary: `recomputed the ${monthLabel(run.periodMonth)} payroll run`,
        after: { payslips: result.count, removed: result.removed.length },
      });
      const totals = await runTotals(tx, [id]);
      return { run: runOut(run, totals.get(id)), skipped: result.skipped, removed: result.removed, negative: result.negative };
    });
  });

  app.delete('/runs/:id', manage, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    await db.transaction(async (tx) => {
      const run = await getRun(tx, id, true);
      assertDraft(run);
      await tx.delete(payrollRuns).where(eq(payrollRuns.id, id));
      await writeAudit(tx, req, {
        action: 'delete',
        entity: 'payroll_run',
        entityId: id,
        summary: `deleted the draft ${monthLabel(run.periodMonth)} payroll run`,
        before: run,
      });
    });
    return reply.status(204).send();
  });

  app.post('/runs/:id/approve', approve, async (req) => {
    const { id } = idParam.parse(req.params);
    return db.transaction((tx) => approveRun(tx, id, actorOf(req)));
  });

  app.post('/runs/:id/pay', approve, async (req) => {
    const { id } = idParam.parse(req.params);
    return db.transaction((tx) => markRunPaid(tx, id, actorOf(req)));
  });

  app.post('/runs/:id/reopen', approve, async (req) => {
    const { id } = idParam.parse(req.params);
    return db.transaction(async (tx) => {
      const run = await getRun(tx, id, true);
      if (run.status === 'draft') throw new ConflictError('The run is already a draft');
      const wasPaid = run.status === 'paid';
      const label = monthLabel(run.periodMonth);
      // a paid run was told to the staff and may be in the bank already: it needs a reason on record
      const { reason } = z.object({ reason: z.string().trim().max(500).optional() }).parse(req.body ?? {});
      if (wasPaid) {
        if (!reason || reason.length < 5) throw new ValidationError('Say why the paid run is reopened');
        // later months worked their tax and loans from this one: they go back to draft first
        const [later] = await tx
          .select({ month: payrollRuns.periodMonth, status: payrollRuns.status })
          .from(payrollRuns)
          .where(and(ne(payrollRuns.status, 'draft'), sql`${payrollRuns.periodMonth} > ${run.periodMonth}`))
          .orderBy(asc(payrollRuns.periodMonth))
          .limit(1);
        if (later) throw new ConflictError(`The ${monthLabel(later.month)} run is ${later.status} and was worked from ${label}. Reopen that run first`);
      }
      const removed = await tx.delete(loansAdvances).where(eq(loansAdvances.runId, id)).returning({ sipId: loansAdvances.sipId });
      for (const sipId of new Set(removed.map((r) => r.sipId))) await rebalanceLoans(tx, sipId);
      const leaveReturned = await returnRunLeave(tx, id);
      const [after] = await tx
        .update(payrollRuns)
        .set({ status: 'draft', approvedBy: null, approvedAt: null, paidAt: null, updatedAt: new Date() })
        .where(eq(payrollRuns.id, id))
        .returning();
      await writeAudit(tx, req, {
        action: 'reopen',
        entity: 'payroll_run',
        entityId: id,
        summary: wasPaid ? `reopened the paid ${label} payroll run: ${reason}` : `reopened the ${label} payroll run`,
        before: { status: run.status, paidAt: run.paidAt },
        after: { status: after.status, loanDeductionsRemoved: removed.length, leaveEntriesReturned: leaveReturned, ...(wasPaid ? { reason } : {}) },
      });
      if (wasPaid) {
        // the staff were told their payslip was ready: tell them it is being corrected
        const slips = await tx.select({ sipId: payslips.sipId }).from(payslips).where(eq(payslips.runId, id));
        for (const s of slips) {
          const uid = await userIdForSip(tx, s.sipId);
          if (uid) await notify(tx, [uid], { title: `Your ${label} payslip is being corrected. It will be back when payroll is approved again`, link: '/me/payslips' });
        }
      }
      const totals = await runTotals(tx, [id]);
      return { run: runOut(after, totals.get(id)) };
    });
  });

  async function runExportRows(id: number) {
    const slips = await db.select().from(payslips).where(eq(payslips.runId, id)).orderBy(asc(payslips.sipId));
    const lines = slips.length
      ? await db.select().from(payslipLines).where(inArray(payslipLines.payslipId, slips.map((s) => s.id)))
      : [];
    return { slips, lines };
  }

  app.get('/runs/:id/export.csv', view, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const run = await getRun(db, id);
    const { slips, lines } = await runExportRows(id);
    const comps = { A: new Set<string>(), B: new Set<string>(), C: new Set<string>() };
    for (const l of lines) comps[l.section].add(l.component);
    // the fixed five first, then any custom section A components
    const aCols = [...A_COMPONENTS, ...[...comps.A].filter((c) => !(A_COMPONENTS as readonly string[]).includes(c)).sort()];
    const cCols = [...AUTO_C_COMPONENTS, ...[...comps.C].filter((c) => !(AUTO_C_COMPONENTS as readonly string[]).includes(c)).sort()];
    const bCols = [...comps.B].sort();
    const sensitive = can(req.auth, 'employees.sensitive');
    const headers = [
      'SIP ID',
      'Name',
      'Department',
      'Designation',
      ...(sensitive ? ['CNIC'] : []),
      'Days of month',
      'Current salary days',
      'New salary days',
      'Not joined days',
      'Unpaid days',
      ...aCols.map((c) => `A ${c}`),
      'A Gross earned',
      ...bCols.map((c) => `B ${c}`),
      'B Total additions',
      ...cCols.map((c) => `C ${c}`),
      'C Total deductions',
      'Net',
    ];
    const rows = slips.map((s) => {
      const snap = s.snapshot as PayslipSnapshot;
      const mine = lines.filter((l) => l.payslipId === s.id);
      const amt = (sec: string, c: string) => mine.filter((l) => l.section === sec && l.component === c).reduce((n, l) => n + l.amount, 0);
      return [
        s.sipId,
        snap.name,
        snap.departmentName,
        snap.designationTitle,
        ...(sensitive ? [snap.cnic] : []),
        snap.daysOfMonth,
        s.currentSalaryDays,
        s.newSalaryDays,
        s.notJoinedDays,
        s.unpaidDays,
        ...aCols.map((c) => amt('A', c)),
        s.grossA,
        ...bCols.map((c) => amt('B', c)),
        s.totalAdditionsB,
        ...cCols.map((c) => amt('C', c)),
        s.totalDeductionsC,
        s.netTotal,
      ];
    });
    return sendCsv(reply, `payroll-${run.periodMonth}.csv`, toCsv(headers, rows));
  });

  app.get('/runs/:id/bank.csv', approve, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const run = await getRun(db, id);
    if (run.status === 'draft') throw new ConflictError('Approve the run before downloading the bank file');
    const { slips } = await runExportRows(id);
    const rows = slips
      .filter((s) => s.netTotal > 0)
      .map((s) => {
        const snap = s.snapshot as PayslipSnapshot;
        return [s.sipId, snap.name, snap.bankName, snap.accountNo, s.netTotal];
      });
    return sendCsv(reply, `bank-transfer-${run.periodMonth}.csv`, toCsv(['SIP ID', 'Name', 'Bank', 'Account number', 'Net'], rows));
  });

  /* ---------------------------------------------------------------- */
  /* Payslips                                                           */
  /* ---------------------------------------------------------------- */

  // payroll.view, or the payslip's own employee once the run is approved
  app.get('/payslips/:id', async (req) => {
    const { id } = idParam.parse(req.params);
    if (!can(req.auth, 'payroll.view')) requireSelf(req);
    return payslipDetail(req, id);
  });

  // PDFs are rendered from the records on every request and never stored
  /**
   * Everything behind one payslip, for explaining it: the month day by day,
   * the sales that were paid, not paid or taken back (this month's and last
   * month's), and the loan ledger. Sales and attendance are read as they are
   * now; `sales.changed` says when that differs from what the payslip holds.
   */
  app.get('/payslips/:id/details', async (req) => {
    const { id } = idParam.parse(req.params);
    const slip = await payslipDetail(req, id);
    const { start, end } = monthBounds(slip.periodMonth);
    const attendanceSettings = await getSetting(db, 'attendance');
    const built = await buildDays(db, [{ sipId: slip.sipId, name: slip.name, department: slip.departmentName, dateOfJoining: slip.dateOfJoining }], start, end);
    const counts = Object.fromEntries(REPORT_COLUMNS.map((c) => [c, 0])) as Record<ReportColumn, number>;
    const dayRows = (built.get(slip.sipId) ?? [])
      .filter((d) => d.day >= slip.dateOfJoining)
      .map((d) => {
        const column = columnOf(d);
        if (column) counts[column]++;
        return {
          day: d.day,
          column,
          label: labelOf(d),
          arrivalAt: d.arrivalAt ?? d.firstAt,
          departureAt: d.departureAt ?? d.lastAt,
          lateMinutes: d.lateMinutes,
          earlyMinutes: d.earlyMinutes,
          note: d.note,
        };
      });
    const plan = await getSetting(db, 'incentives');
    const lines = await saleBreakdown(db, slip.periodMonth, slip.sipId, plan);
    const now = (await salesCounts(db, slip.periodMonth, [slip.sipId])).get(slip.sipId) ?? { closer: 0, fronter: 0 };
    const held = { closer: slip.sales?.closer ?? 0, fronter: slip.sales?.fronter ?? 0 };
    const ledger = await db
      .select({ id: loansAdvances.id, entryType: loansAdvances.entryType, amount: loansAdvances.amount, entryDate: loansAdvances.entryDate, note: loansAdvances.note, balanceAfter: loansAdvances.balanceAfter })
      .from(loansAdvances)
      .where(eq(loansAdvances.sipId, slip.sipId))
      .orderBy(desc(loansAdvances.id))
      .limit(24);
    return {
      payslipId: slip.id,
      sipId: slip.sipId,
      periodMonth: slip.periodMonth,
      attendance: { timeZone: attendanceSettings.timeZone, counts, days: dayRows },
      sales: {
        lines,
        onPayslip: held,
        now: { closer: now.closer, fronter: now.fronter },
        changed: held.closer !== now.closer || held.fronter !== now.fronter,
      },
      loan: { entries: ledger },
    };
  });

  /**
   * Sales counter check for a run: per person, the sales received for the
   * month, how many are cancelled, how many count now, and how many the
   * payslip was worked on. A row is flagged when the last two differ, or when
   * someone with counted sales has no payslip in the run.
   */
  app.get('/runs/:id/sales-check', view, async (req) => {
    const { id } = idParam.parse(req.params);
    const run = await getRun(db, id);
    const { start, end } = monthBounds(run.periodMonth);
    const received = await db
      .select({
        sipId: sales.sipId,
        name: employeeNameSql,
        closer: sql<number>`count(*) filter (where ${sales.role} = 'closer' and ${sales.status} = 'confirmed')::int`,
        fronter: sql<number>`count(*) filter (where ${sales.role} = 'fronter' and ${sales.status} = 'confirmed')::int`,
        cancelled: sql<number>`count(*) filter (where ${sales.status} = 'confirmed' and ${sales.cancelledOn} is not null and ${sales.cancelledOn} <= ${end})::int`,
        voided: sql<number>`count(*) filter (where ${sales.status} = 'void')::int`,
      })
      .from(sales)
      .innerJoin(employees, eq(sales.sipId, employees.sipId))
      .where(and(sql`${sales.saleDate} >= ${start}`, lte(sales.saleDate, end)))
      .groupBy(sales.sipId, employees.firstName, employees.middleInitial, employees.lastName);
    const counted = await salesCounts(db, run.periodMonth);
    const slips = await db.select({ id: payslips.id, sipId: payslips.sipId, snapshot: payslips.snapshot }).from(payslips).where(eq(payslips.runId, id));
    const slipOf = new Map(slips.map((s) => [s.sipId, s]));
    const seen = new Set<string>();
    const rows = received.map((r) => {
      seen.add(r.sipId);
      const now = counted.get(r.sipId) ?? { closer: 0, fronter: 0 };
      const slip = slipOf.get(r.sipId);
      const held = slip ? ((slip.snapshot as PayslipSnapshot).sales ?? { closer: 0, fronter: 0 }) : null;
      const status = !held ? (now.closer + now.fronter > 0 ? 'noPayslip' : 'ok') : held.closer !== now.closer || held.fronter !== now.fronter ? 'changed' : 'ok';
      return { ...r, countedCloser: now.closer, countedFronter: now.fronter, payslipId: slip?.id ?? null, payslipCloser: held?.closer ?? null, payslipFronter: held?.fronter ?? null, status };
    });
    // a payslip that holds sales the month no longer has
    for (const s of slips) {
      const held = (s.snapshot as PayslipSnapshot).sales;
      if (seen.has(s.sipId) || !held || held.closer + held.fronter === 0) continue;
      rows.push({ sipId: s.sipId, name: (s.snapshot as PayslipSnapshot).name, closer: 0, fronter: 0, cancelled: 0, voided: 0, countedCloser: 0, countedFronter: 0, payslipId: s.id, payslipCloser: held.closer, payslipFronter: held.fronter, status: 'changed' });
    }
    rows.sort((a, b) => Number(a.status === 'ok') - Number(b.status === 'ok') || b.closer + b.fronter - (a.closer + a.fronter) || a.name.localeCompare(b.name));
    return {
      month: run.periodMonth,
      runStatus: run.status,
      rows,
      flagged: rows.filter((r) => r.status !== 'ok').length,
      totals: {
        received: rows.reduce((n, r) => n + r.closer + r.fronter, 0),
        cancelled: rows.reduce((n, r) => n + r.cancelled, 0),
        counted: rows.reduce((n, r) => n + r.countedCloser + r.countedFronter, 0),
        onPayslips: rows.reduce((n, r) => n + (r.payslipCloser ?? 0) + (r.payslipFronter ?? 0), 0),
      },
    };
  });

  app.get('/payslips/:id/pdf', async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { download } = z.object({ download: z.enum(['1', 'true']).optional() }).parse(req.query);
    if (!can(req.auth, 'payroll.view')) requireSelf(req);
    const p = await payslipDetail(req, id);
    const pdf = await renderPayslipsPdf([p], `Payslip ${p.sipId} ${p.periodMonth}`);
    return sendPdf(reply, `payslip-${p.sipId}-${p.periodMonth}.pdf`, pdf, !!download);
  });

  // platform route: the payslips are read inside the company transaction, and the
  // PDF is drawn after it closes, so a long run never holds a database connection
  app.get('/runs/:id/payslips.pdf', { ...view, config: { platform: true } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { run, all } = await runInCompany(req.auth.companyId, async () => {
      const run = await getRun(db, id);
      const ids = await db
        .select({ id: payslips.id })
        .from(payslips)
        .where(eq(payslips.runId, id))
        .orderBy(asc(payslips.sipId));
      if (ids.length === 0) throw new NotFoundError('This run has no payslips');
      const all = [];
      for (const r of ids) all.push(await payslipDetail(req, r.id));
      return { run, all };
    });
    const pdf = await renderPayslipsPdf(all, `Payslips ${run.periodMonth}`);
    return sendPdf(reply, `payslips-${run.periodMonth}.pdf`, pdf, true);
  });

  const lineBody = z
    .object({
      section: z.enum(['B', 'C']),
      component: z.string().trim().min(1).max(60),
      amount: money.refine((n) => n > 0, 'Enter an amount above 0').optional(),
      /** overtime hours: the amount is worked out from the person's pay and the overtime rule */
      hours: z.number().min(0.25).max(400).optional(),
    })
    .refine((b) => b.amount !== undefined || (b.section === 'B' && b.hours !== undefined), { path: ['amount'], message: 'Enter an amount above 0' });

  /** Overtime for `hours` at this person's pay in the run's month. */
  async function overtimeFor(tx: DbOrTx, run: Run, sipId: string, hours: number): Promise<number> {
    const rules = await getSetting(tx, 'payroll');
    const { end } = monthBounds(run.periodMonth);
    const [latest] = await tx
      .select()
      .from(salaryStructures)
      .where(and(eq(salaryStructures.sipId, sipId), lte(salaryStructures.effectiveFrom, end)))
      .orderBy(desc(salaryStructures.effectiveFrom))
      .limit(1);
    if (!latest) throw new ValidationError('This person has no salary to work overtime out from');
    const base = rules.overtime.base === 'basic' ? (componentsOf(latest).find((c) => c.key === BASIC_KEY)?.amount ?? 0) : latest.grossSalary;
    const days = rules.prorationBasis === 'working' ? run.workingDays : run.daysOfMonth;
    const amount = overtimePay(hours, base, days, rules.overtime);
    if (amount <= 0) throw new ValidationError('Overtime came to nothing. Check the salary and the overtime rule');
    return amount;
  }

  async function draftPayslip(tx: DbOrTx, payslipId: number) {
    const [p] = await tx.select().from(payslips).where(eq(payslips.id, payslipId));
    if (!p) throw new NotFoundError('Payslip not found');
    const run = await getRun(tx, p.runId, true);
    assertDraft(run);
    return { p, run };
  }

  function checkComponent(section: 'B' | 'C', component: string) {
    const reserved: readonly string[] = section === 'C' ? AUTO_C_COMPONENTS : Object.values(ROLE_COMPONENT);
    if (reserved.some((r) => r.toLowerCase() === component.toLowerCase())) {
      throw new ValidationError(
        section === 'C' ? `${component} is computed by the engine; add an Other deduction instead` : `${component} comes from recorded sales; record or void sales instead`,
      );
    }
  }

  /** Recompute after a manual line change; refuses a change that makes net negative. */
  async function recomputeOne(tx: DbOrTx, run: Run, sipId: string) {
    const ctx = await loadContext(tx);
    const { result } = await computeAndSave(tx, run, sipId, ctx);
    if (result.net < 0) throw new ValidationError(`That makes net pay negative (${pkr(result.net)})`);
    return result;
  }

  app.post('/payslips/:id/lines', manage, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const body = lineBody.parse(req.body);
    checkComponent(body.section, body.component);
    await db.transaction(async (tx) => {
      const { p, run } = await draftPayslip(tx, id);
      const [{ n }] = await tx.select({ n: count() }).from(payslipLines).where(eq(payslipLines.payslipId, id));
      const byHours = body.section === 'B' && body.hours !== undefined;
      const amount = byHours ? await overtimeFor(tx, run, p.sipId, body.hours!) : body.amount!;
      const component = byHours ? `${body.component} (${body.hours} h)` : body.component;
      body.amount = amount;
      body.component = component;
      const [line] = await tx
        .insert(payslipLines)
        .values({ payslipId: id, section: body.section, component, amount, isManual: true, sortOrder: 100 + n })
        .returning();
      await recomputeOne(tx, run, p.sipId);
      const name = (p.snapshot as PayslipSnapshot).name;
      await writeAudit(tx, req, {
        action: 'add_line',
        entity: 'payslip',
        entityId: id,
        summary: `added ${body.component} of ${pkr(body.amount)} to ${name}'s ${monthLabel(run.periodMonth)} payslip`,
        after: line,
      });
    });
    return reply.status(201).send(await payslipDetail(req, id));
  });

  app.patch('/payslips/:id/lines/:lineId', manage, async (req) => {
    const { id, lineId } = z.object({ id: z.coerce.number().int(), lineId: z.coerce.number().int() }).parse(req.params);
    const body = z
      .object({ component: z.string().trim().min(1).max(60).optional(), amount: money.refine((n) => n > 0, 'Enter an amount above 0').optional() })
      .parse(req.body);
    await db.transaction(async (tx) => {
      const { p, run } = await draftPayslip(tx, id);
      const [before] = await tx.select().from(payslipLines).where(and(eq(payslipLines.id, lineId), eq(payslipLines.payslipId, id)));
      if (!before) throw new NotFoundError('Line not found');
      if (!before.isManual) throw new ValidationError('Computed lines cannot be edited');
      if (body.component) checkComponent(before.section as 'B' | 'C', body.component);
      const [after] = await tx.update(payslipLines).set(body).where(eq(payslipLines.id, lineId)).returning();
      await recomputeOne(tx, run, p.sipId);
      const name = (p.snapshot as PayslipSnapshot).name;
      await writeAudit(tx, req, {
        action: 'update_line',
        entity: 'payslip',
        entityId: id,
        summary: `changed ${after.component} to ${pkr(after.amount)} on ${name}'s ${monthLabel(run.periodMonth)} payslip`,
        before,
        after,
      });
    });
    return payslipDetail(req, id);
  });

  app.delete('/payslips/:id/lines/:lineId', manage, async (req) => {
    const { id, lineId } = z.object({ id: z.coerce.number().int(), lineId: z.coerce.number().int() }).parse(req.params);
    await db.transaction(async (tx) => {
      const { p, run } = await draftPayslip(tx, id);
      const [before] = await tx.select().from(payslipLines).where(and(eq(payslipLines.id, lineId), eq(payslipLines.payslipId, id)));
      if (!before) throw new NotFoundError('Line not found');
      if (!before.isManual) throw new ValidationError('Computed lines cannot be removed');
      await tx.delete(payslipLines).where(eq(payslipLines.id, lineId));
      await recomputeOne(tx, run, p.sipId);
      const name = (p.snapshot as PayslipSnapshot).name;
      await writeAudit(tx, req, {
        action: 'remove_line',
        entity: 'payslip',
        entityId: id,
        summary: `removed ${before.component} from ${name}'s ${monthLabel(run.periodMonth)} payslip`,
        before,
      });
    });
    return payslipDetail(req, id);
  });

  /* ---------------------------------------------------------------- */
  /* Self-service                                                       */
  /* ---------------------------------------------------------------- */

  app.get('/me/payslips', async (req) => {
    const sipId = requireSelf(req);
    const rows = await db
      .select(payslipListCols)
      .from(payslips)
      .innerJoin(payrollRuns, eq(payslips.runId, payrollRuns.id))
      .where(and(eq(payslips.sipId, sipId), ne(payrollRuns.status, 'draft')))
      .orderBy(desc(payrollRuns.periodMonth));
    return { data: rows };
  });

  /* ---------------------------------------------------------------- */
  /* Employee salary panel                                              */
  /* ---------------------------------------------------------------- */

  app.get('/employees/:sipId/salary', async (req) => {
    const { sipId } = sipParam.parse(req.params);
    const full = can(req.auth, 'payroll.view');
    if (!full && req.auth.sipId !== sipId) throw new ForbiddenError('You cannot view this salary');
    await getEmployee(sipId);
    const { current, history } = await structureHistory(sipId);
    const loan = await loanPosition(db, sipId);
    const slips = await db
      .select(payslipListCols)
      .from(payslips)
      .innerJoin(payrollRuns, eq(payslips.runId, payrollRuns.id))
      .where(and(eq(payslips.sipId, sipId), full ? undefined : ne(payrollRuns.status, 'draft')))
      .orderBy(desc(payrollRuns.periodMonth))
      .limit(6);
    return { current, history, loan, payslips: slips };
  });

  /* ---------------------------------------------------------------- */
  /* Salary structures                                                  */
  /* ---------------------------------------------------------------- */

  app.get('/structures', view, async (req) => {
    const q = paginationSchema
      .extend({
        search: z.string().trim().optional(),
        departmentId: z.coerce.number().int().optional(),
        missing: z.enum(['true', 'false']).optional(),
        status: z.enum(['active', 'pending', 'inactive', 'current']).default('current'),
      })
      .parse(req.query);
    const today = todayISO();
    const term = q.search ? `%${q.search}%` : null;
    const hasCurrent = sql`exists (select 1 from salary_structures ss where ss.sip_id = "employees"."sip_id" and ss.effective_from <= ${today})`;
    const where = and(
      q.status === 'current' ? inArray(employees.status, ['active', 'pending']) : eq(employees.status, q.status),
      q.departmentId ? eq(employees.departmentId, q.departmentId) : undefined,
      q.missing === 'true' ? sql`not ${hasCurrent}` : undefined,
      term ? or(ilike(employees.sipId, term), ilike(employeeNameSql, term)) : undefined,
    );
    const [{ total }] = await db.select({ total: count() }).from(employees).where(where);
    const emps = await db
      .select({
        sipId: employees.sipId,
        name: employeeNameSql,
        status: employees.status,
        dateOfJoining: employees.dateOfJoining,
        departmentName: departments.name,
        designationTitle: designations.title,
      })
      .from(employees)
      .leftJoin(departments, eq(employees.departmentId, departments.id))
      .leftJoin(designations, eq(employees.designationId, designations.id))
      .where(where)
      .orderBy(asc(employees.firstName), asc(employees.lastName))
      .limit(q.pageSize)
      .offset(offsetOf(q));
    const ids = emps.map((e) => e.sipId);
    const rows = ids.length
      ? await db.select(structureCols).from(salaryStructures).where(inArray(salaryStructures.sipId, ids)).orderBy(asc(salaryStructures.effectiveFrom))
      : [];
    const [{ missingCount }] = await db
      .select({ missingCount: count() })
      .from(employees)
      .where(and(inArray(employees.status, ['active', 'pending']), sql`not ${hasCurrent}`));
    const data = emps.map((e) => {
      const mine = rows.filter((r) => r.sipId === e.sipId);
      const past = mine.filter((r) => r.effectiveFrom <= today);
      return {
        ...e,
        current: past[past.length - 1] ?? null,
        next: mine.find((r) => r.effectiveFrom > today) ?? null,
        rows: mine.length,
      };
    });
    return { data, meta: { ...pageMeta(q, total), missing: missingCount } };
  });

  app.get('/structures/:sipId', view, async (req) => {
    const { sipId } = sipParam.parse(req.params);
    const employee = await getEmployee(sipId);
    const { current, history } = await structureHistory(sipId);
    return { employee, current, data: history };
  });

  app.post('/structures', manage, async (req, reply) => {
    const body = z
      .object({
        sipId: z.string().trim().min(1),
        effectiveFrom: isoDate,
        /**
         * Three ways to give the pay: just the gross (split by the section A
         * percentages in Payroll rules), the components themselves, or the five
         * fixed amounts (older clients).
         */
        grossSalary: money.optional(),
        components: z
          .array(z.object({ key: z.string().trim().max(40).optional(), name: z.string().trim().min(1).max(60), amount: money }))
          .min(1)
          .max(20)
          .optional(),
        basicSalary: money.optional(),
        houseRent: money.default(0),
        medicalAllowance: money.default(0),
        petrolAllowance: money.default(0),
        otherAllowance: money.default(0),
        pfApplicable: z.boolean().default(true),
        eobiApplicable: z.boolean().default(true),
        whtApplicable: z.boolean().default(true),
        note: z.string().trim().max(300).optional(),
      })
      .parse(req.body);
    const row = await db.transaction(async (tx) => {
      const [emp] = await tx.select().from(employees).where(eq(employees.sipId, body.sipId));
      if (!emp) throw new NotFoundError('Employee not found');
      if (emp.status === 'inactive') throw new ValidationError('This employee is inactive');
      if (body.effectiveFrom < emp.dateOfJoining) throw new ValidationError('The effective date cannot be before the joining date');
      const [locked] = await tx
        .select({ periodMonth: payrollRuns.periodMonth })
        .from(payrollRuns)
        .where(and(ne(payrollRuns.status, 'draft'), sql`${payrollRuns.periodMonth} >= ${body.effectiveFrom.slice(0, 7)}`))
        .orderBy(desc(payrollRuns.periodMonth))
        .limit(1);
      if (locked) {
        throw new ValidationError(`${monthLabel(locked.periodMonth)} payroll is already approved; pick a date after it or reopen that run`);
      }
      const [dupe] = await tx
        .select({ id: salaryStructures.id })
        .from(salaryStructures)
        .where(and(eq(salaryStructures.sipId, body.sipId), eq(salaryStructures.effectiveFrom, body.effectiveFrom)));
      if (dupe) throw new ConflictError('A salary row already starts on that date');
      const [prev] = await tx
        .select()
        .from(salaryStructures)
        .where(and(eq(salaryStructures.sipId, body.sipId), lte(salaryStructures.effectiveFrom, body.effectiveFrom)))
        .orderBy(desc(salaryStructures.effectiveFrom))
        .limit(1);
      const pay = await payOf(tx, body);
      const gross = pay.grossSalary;
      const [created] = await tx
        .insert(salaryStructures)
        .values({
          sipId: body.sipId,
          effectiveFrom: body.effectiveFrom,
          ...pay,
          pfApplicable: body.pfApplicable,
          eobiApplicable: body.eobiApplicable,
          whtApplicable: body.whtApplicable,
          note: body.note ?? null,
          createdBy: req.auth.userId,
        })
        .returning();
      const name = fullName(emp);
      await writeAudit(tx, req, {
        action: prev ? 'increment' : 'create',
        entity: 'salary_structure',
        entityId: created.id,
        summary: prev
          ? `changed ${name}'s gross salary from ${pkr(prev.grossSalary)} to ${pkr(gross)} from ${dateLabel(body.effectiveFrom)}`
          : `set ${name}'s gross salary to ${pkr(gross)} from ${dateLabel(body.effectiveFrom)}`,
        before: prev ?? null,
        after: created,
      });
      return created;
    });
    return reply.status(201).send(row);
  });

  app.delete('/structures/rows/:id', manage, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    await db.transaction(async (tx) => {
      const [row] = await tx.select().from(salaryStructures).where(eq(salaryStructures.id, id));
      if (!row) throw new NotFoundError('Salary row not found');
      if (row.effectiveFrom <= todayISO()) throw new ValidationError('Only a future-dated salary row can be deleted');
      await tx.delete(salaryStructures).where(eq(salaryStructures.id, id));
      const [emp] = await tx.select().from(employees).where(eq(employees.sipId, row.sipId));
      await writeAudit(tx, req, {
        action: 'delete',
        entity: 'salary_structure',
        entityId: id,
        summary: `removed the salary change for ${emp ? fullName(emp) : row.sipId} planned from ${dateLabel(row.effectiveFrom)}`,
        before: row,
      });
    });
    return reply.status(204).send();
  });

  /* ---------------------------------------------------------------- */
  /* Loans and advances                                                 */
  /* ---------------------------------------------------------------- */

  app.get('/loans', view, async (req) => {
    const q = z.object({ search: z.string().trim().optional(), all: z.enum(['true', 'false']).optional() }).parse(req.query);
    const term = q.search ? `%${q.search}%` : null;
    const rows = await db
      .select({
        sipId: loansAdvances.sipId,
        balance: loansAdvances.balanceAfter,
        lastEntryDate: loansAdvances.entryDate,
        name: employeeNameSql,
        status: employees.status,
        departmentName: departments.name,
      })
      .from(loansAdvances)
      .innerJoin(employees, eq(loansAdvances.sipId, employees.sipId))
      .leftJoin(departments, eq(employees.departmentId, departments.id))
      .where(
        and(
          sql`${loansAdvances.id} in (select max(id) from ${loansAdvances} group by ${loansAdvances.sipId})`,
          q.all === 'true' ? undefined : gt(loansAdvances.balanceAfter, 0),
          term ? or(ilike(employees.sipId, term), ilike(employeeNameSql, term)) : undefined,
        ),
      )
      .orderBy(desc(loansAdvances.balanceAfter));
    const data = [];
    for (const r of rows) {
      const pos = await loanPosition(db, r.sipId);
      data.push({ ...r, installment: pos.installment });
    }
    return { data };
  });

  app.get('/loans/:sipId', view, async (req) => {
    const { sipId } = sipParam.parse(req.params);
    const employee = await getEmployee(sipId);
    const rows = await db
      .select({
        id: loansAdvances.id,
        entryType: loansAdvances.entryType,
        amount: loansAdvances.amount,
        installment: loansAdvances.installment,
        entryDate: loansAdvances.entryDate,
        runId: loansAdvances.runId,
        periodMonth: payrollRuns.periodMonth,
        note: loansAdvances.note,
        balanceAfter: loansAdvances.balanceAfter,
        createdAt: loansAdvances.createdAt,
      })
      .from(loansAdvances)
      .leftJoin(payrollRuns, eq(loansAdvances.runId, payrollRuns.id))
      .where(eq(loansAdvances.sipId, sipId))
      .orderBy(desc(loansAdvances.id));
    const pos = await loanPosition(db, sipId);
    return { employee, ...pos, data: rows };
  });

  app.post('/loans', manage, async (req, reply) => {
    const body = z
      .object({
        sipId: z.string().trim().min(1),
        type: z.enum(['loan', 'advance']),
        amount: money.refine((n) => n > 0, 'Enter an amount above 0'),
        installment: money.refine((n) => n > 0, 'Enter a monthly installment above 0'),
        entryDate: isoDate,
        note: z.string().trim().max(300).optional(),
      })
      .parse(req.body);
    const row = await db.transaction(async (tx) => {
      const [emp] = await tx.select().from(employees).where(eq(employees.sipId, body.sipId)).for('update');
      if (!emp) throw new NotFoundError('Employee not found');
      if (emp.status === 'inactive') throw new ValidationError('This employee is inactive');
      const pos = await loanPosition(tx, body.sipId);
      // the installment recovers the whole balance, what was owed before included
      if (body.installment > pos.balance + body.amount) {
        throw new ValidationError('The installment cannot exceed what is owed');
      }
      const [created] = await tx
        .insert(loansAdvances)
        .values({
          sipId: body.sipId,
          entryType: body.type,
          amount: body.amount,
          installment: body.installment,
          entryDate: body.entryDate,
          note: body.note ?? null,
          balanceAfter: pos.balance + body.amount,
          createdBy: req.auth.userId,
        })
        .returning();
      await writeAudit(tx, req, {
        action: 'create',
        entity: 'loan',
        entityId: created.id,
        summary: `gave ${fullName(emp)} ${body.type === 'loan' ? 'a loan' : 'an advance'} of ${pkr(body.amount)}, ${pkr(body.installment)} a month`,
        after: created,
      });
      return created;
    });
    return reply.status(201).send(row);
  });

  app.post('/loans/:sipId/entries', manage, async (req, reply) => {
    const { sipId } = sipParam.parse(req.params);
    const body = z
      .object({
        type: z.enum(['repayment', 'waiver']),
        amount: money.refine((n) => n > 0, 'Enter an amount above 0'),
        entryDate: isoDate,
        note: z.string().trim().max(300).optional(),
      })
      .parse(req.body);
    const row = await db.transaction(async (tx) => {
      const [emp] = await tx.select().from(employees).where(eq(employees.sipId, sipId)).for('update');
      if (!emp) throw new NotFoundError('Employee not found');
      const pos = await loanPosition(tx, sipId);
      if (body.amount > pos.balance) throw new ValidationError(`The outstanding balance is ${pkr(pos.balance)}`);
      const [created] = await tx
        .insert(loansAdvances)
        .values({
          sipId,
          entryType: body.type === 'waiver' ? 'waiver' : 'deduction',
          amount: -body.amount,
          entryDate: body.entryDate,
          note: body.note ?? (body.type === 'repayment' ? 'Manual repayment' : null),
          balanceAfter: pos.balance - body.amount,
          createdBy: req.auth.userId,
        })
        .returning();
      await writeAudit(tx, req, {
        action: body.type,
        entity: 'loan',
        entityId: created.id,
        summary:
          body.type === 'waiver'
            ? `waived ${pkr(body.amount)} of ${fullName(emp)}'s loan balance`
            : `recorded a loan repayment of ${pkr(body.amount)} from ${fullName(emp)}`,
        after: created,
      });
      return created;
    });
    return reply.status(201).send(row);
  });

  /* ---------------------------------------------------------------- */
  /* Payroll rules                                                      */
  /* ---------------------------------------------------------------- */

  app.get('/settings', { preHandler: requirePermission('payroll.view', 'payroll.manage', 'settings.manage') }, async () => {
    const payroll = await getSetting(db, 'payroll');
    const leave = await getSetting(db, 'leave');
    return { ...payroll, weekendDays: leave.weekendDays };
  });

  /** Section A components with their share of the gross, and the earnings / deductions HR picks from. */
  app.get('/components', { preHandler: requirePermission('payroll.view', 'payroll.manage', 'settings.manage') }, async () => getSetting(db, 'salaryComponents'));

  app.put('/components', { preHandler: requirePermission('payroll.manage', 'settings.manage') }, async (req) => {
    const item = z.object({ name: z.string().trim().min(1).max(60), amount: money.nullable().default(null) });
    const body = z
      .object({
        sectionA: z
          .array(z.object({ key: z.string().trim().max(40).optional(), name: z.string().trim().min(1).max(60), percent: z.number().min(0).max(100) }))
          .min(1)
          .max(20),
        additions: z.array(item).max(60),
        deductions: z.array(item).max(60),
      })
      .parse(req.body);
    const used = new Set<string>();
    const sectionA = body.sectionA.map((c) => {
      let key = c.key && c.key.length ? c.key : keyOf(c.name);
      if (c.name.toLowerCase() === 'basic') key = BASIC_KEY;
      while (used.has(key)) key = key + '_2';
      used.add(key);
      return { key, name: key === BASIC_KEY ? 'Basic' : c.name, percent: Math.round(c.percent * 100) / 100 };
    });
    const problems = sectionAProblems(sectionA);
    if (problems.length) throw new ValidationError(problems.join('. '));
    const reservedB = Object.values(ROLE_COMPONENT).map((x) => x.toLowerCase());
    const reservedC = (AUTO_C_COMPONENTS as readonly string[]).map((x) => x.toLowerCase());
    const clean = (list: Array<{ name: string; amount: number | null }>, reserved: string[]) => {
      const seen = new Set<string>();
      return list.filter((i) => {
        const n = i.name.toLowerCase();
        if (reserved.includes(n)) throw new ValidationError('"' + i.name + '" is worked out automatically, so it cannot be picked by hand');
        if (seen.has(n)) return false;
        seen.add(n);
        return true;
      });
    };
    const value = { sectionA, additions: clean(body.additions, reservedB), deductions: clean(body.deductions, reservedC) };
    await db.transaction(async (tx) => {
      const before = await getSetting(tx, 'salaryComponents');
      await setSetting(tx, 'salaryComponents', value, req.auth.userId);
      await writeAudit(tx, req, { action: 'update', entity: 'settings', entityId: 'salary_components', summary: 'updated the salary components', before, after: value });
    });
    return value;
  });

  app.put('/settings', { preHandler: requirePermission('payroll.manage', 'settings.manage') }, async (req) => {
    const body = settingsSchema.parse(req.body) as PayrollSettings;
    await db.transaction(async (tx) => {
      const before = await getSetting(tx, 'payroll');
      await setSetting(tx, 'payroll', body, req.auth.userId);
      await writeAudit(tx, req, { action: 'update', entity: 'settings', entityId: 'payroll', summary: 'updated the payroll rules', before, after: body });
    });
    const leave = await getSetting(db, 'leave');
    return { ...body, weekendDays: leave.weekendDays };
  });
}

