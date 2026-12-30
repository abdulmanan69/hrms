/**
 * Database side of payroll: loads what the engine needs for one employee and
 * month, runs it, and stores the payslip with its lines and snapshot.
 */
import { and, asc, desc, eq, gte, inArray, isNotNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { config } from '../config.js';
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
import { daysInMonth, monthBounds, weekendOn, workingDaysBetween } from '../lib/dates.js';
import { notify, writeAudit } from '../lib/audit.js';
import { ConflictError, NotFoundError, ValidationError } from '../lib/errors.js';
import { computePayslip, monthsToTaxYearEnd, taxYearStart, type EngineAttendance, type EngineResult, type EngineTaxYear } from './payrollEngine.js';
import { buildDays } from '../routes/attendance.js';
import { appendLedger, balancesFor } from './leaveLedger.js';
import { leaveLedger } from '../db/schema.js';
import { unpaidDaysByMonth } from './leaveUnpaid.js';
import { fullName, userIdForSip, userIdsWithPermission } from './people.js';
import { getSetting, type IncentiveSettings, type LeaveSettings, type PayrollSettings } from './settings.js';
import { incentiveAdditions, incentiveOf, rewardsFor } from './sales.js';
import { planFor } from './incentives.js';
import { CANCELLED_COMPONENT, type PersonRewards, type RewardDetail } from './clientRewards.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** '2026-11' → 'November 2026' */
export function monthLabel(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}

/** 55161 → '55,161' */
export function pkr(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

export interface PayrollContext {
  payroll: PayrollSettings;
  leave: LeaveSettings;
  incentives: IncentiveSettings;
}

export async function loadContext(tx: DbOrTx): Promise<PayrollContext> {
  return { payroll: await getSetting(tx, 'payroll'), leave: await getSetting(tx, 'leave'), incentives: await getSetting(tx, 'incentives') };
}

/* ------------------------------------------------------------------ */
/* Loans                                                                */
/* ------------------------------------------------------------------ */

/** Outstanding balance and the installment of the latest loan/advance given. */
export async function loanPosition(tx: DbOrTx, sipId: string): Promise<{ balance: number; installment: number }> {
  const [last] = await tx
    .select({ balance: loansAdvances.balanceAfter })
    .from(loansAdvances)
    .where(eq(loansAdvances.sipId, sipId))
    .orderBy(desc(loansAdvances.id))
    .limit(1);
  const [given] = await tx
    .select({ installment: loansAdvances.installment })
    .from(loansAdvances)
    .where(and(eq(loansAdvances.sipId, sipId), inArray(loansAdvances.entryType, ['loan', 'advance']), isNotNull(loansAdvances.installment)))
    .orderBy(desc(loansAdvances.id))
    .limit(1);
  return { balance: last?.balance ?? 0, installment: given?.installment ?? 0 };
}

/** Recomputes balance_after on every ledger row of an employee (after a row is removed). */
export async function rebalanceLoans(tx: DbOrTx, sipId: string): Promise<void> {
  const rows = await tx.select().from(loansAdvances).where(eq(loansAdvances.sipId, sipId)).orderBy(asc(loansAdvances.id));
  let bal = 0;
  for (const r of rows) {
    bal += r.amount;
    if (r.balanceAfter !== bal) await tx.update(loansAdvances).set({ balanceAfter: bal }).where(eq(loansAdvances.id, r.id));
  }
}

/* ------------------------------------------------------------------ */
/* Attendance and the tax year                                          */
/* ------------------------------------------------------------------ */

/**
 * Absent days, half days, late arrivals, early leavings and leave days in a month, per person, read from
 * the attendance sheet exactly as HR sees it (days set by hand included).
 * Days after a leaver's last working day are not counted.
 */
export async function attendanceCounts(tx: DbOrTx, month: string, sipIds: string[]): Promise<Map<string, EngineAttendance>> {
  const out = new Map<string, EngineAttendance>();
  if (!sipIds.length) return out;
  const { start, end } = monthBounds(month);
  const people = await tx
    .select({ sipId: employees.sipId, dateOfJoining: employees.dateOfJoining, status: employees.status, deactivatedAt: employees.deactivatedAt })
    .from(employees)
    .where(inArray(employees.sipId, sipIds));
  const days = await buildDays(
    tx,
    people.map((p) => ({ sipId: p.sipId, name: '', department: null, dateOfJoining: p.dateOfJoining })),
    start,
    end,
  );
  for (const p of people) {
    const last = p.status === 'inactive' && p.deactivatedAt ? new Intl.DateTimeFormat('en-CA', { timeZone: config.TZ_BUSINESS }).format(p.deactivatedAt) : null;
    const c: EngineAttendance = { absent: 0, halfDays: 0, lates: 0 };
    for (const d of days.get(p.sipId) ?? []) {
      if (d.day < p.dateOfJoining || (last && d.day > last)) continue;
      if (d.status === 'absent') c.absent++;
      else if (d.status === 'half_day') c.halfDays++;
      // an excused late arrival or early leaving stays on the sheet and is not cut
      else if (d.status === 'late') c.lates += d.excused ? 0 : 1;
      else if (d.status === 'early_left') c.earlyLeft = (c.earlyLeft ?? 0) + (d.excused ? 0 : 1);
      else if (d.status === 'leave') c.leave = (c.leave ?? 0) + 1;
    }
    out.set(p.sipId, c);
  }
  return out;
}

/** Reference on the leave ledger rows a run wrote when absences used up paid leave. */
export const runLeaveRef = (runId: number) => `payroll_run:${runId}`;

/**
 * Splits leave days over the person's paid leave types, in the order the
 * types are listed, never taking a type below zero. Half days at a time.
 */
export function splitOverTypes(days: number, balances: Array<{ leaveTypeId: number; name: string; balance: number }>) {
  const out: Array<{ leaveTypeId: number; name: string; days: number }> = [];
  let left = days;
  for (const b of balances) {
    if (left <= 0) break;
    const take = Math.min(left, Math.max(0, Math.floor(b.balance * 2) / 2));
    if (take > 0) out.push({ leaveTypeId: b.leaveTypeId, name: b.name, days: take });
    left -= take;
  }
  return out;
}

/** The person's paid leave balances, in the order the types are listed. */
async function paidBalances(tx: DbOrTx, sipId: string) {
  return (await balancesFor(tx, sipId)).filter((b) => b.isPaid && (b.balance ?? 0) > 0).map((b) => ({ leaveTypeId: b.leaveTypeId, name: b.name, balance: b.balance ?? 0 }));
}

/** Recomputes balance_after on one person's rows of one leave type (after rows are removed). */
async function rebalanceLeave(tx: DbOrTx, sipId: string, leaveTypeId: number): Promise<void> {
  const rows = await tx
    .select()
    .from(leaveLedger)
    .where(and(eq(leaveLedger.sipId, sipId), eq(leaveLedger.leaveTypeId, leaveTypeId)))
    .orderBy(asc(leaveLedger.id));
  let bal = 0;
  for (const r of rows) {
    bal = Math.round((bal + r.days) * 100) / 100;
    if (r.balanceAfter !== bal) await tx.update(leaveLedger).set({ balanceAfter: bal }).where(eq(leaveLedger.id, r.id));
  }
}

/** Gives back the paid leave a run took for absences (when an approved run is reopened). */
export async function returnRunLeave(tx: DbOrTx, runId: number): Promise<number> {
  const gone = await tx.delete(leaveLedger).where(eq(leaveLedger.reference, runLeaveRef(runId))).returning({ sipId: leaveLedger.sipId, leaveTypeId: leaveLedger.leaveTypeId });
  const pairs = new Map(gone.map((g) => [`${g.sipId}:${g.leaveTypeId}`, g]));
  for (const g of pairs.values()) await rebalanceLeave(tx, g.sipId, g.leaveTypeId);
  return gone.length;
}

/**
 * Taxable pay and tax on the person's earlier payslips of this tax year
 * (July to June), from runs already approved or paid.
 */
export async function taxYearSoFar(tx: DbOrTx, month: string, sipId: string): Promise<EngineTaxYear> {
  const rows = await tx
    .select({
      id: payslips.id,
      grossA: payslips.grossA,
      totalB: payslips.totalAdditionsB,
      snapshot: payslips.snapshot,
      tax: sql<number>`coalesce((select sum(l.amount) from payslip_lines l where l.payslip_id = "payslips"."id" and l.component = 'Withholding tax' and l.is_manual = false), 0)::int`,
    })
    .from(payslips)
    .innerJoin(payrollRuns, eq(payslips.runId, payrollRuns.id))
    .where(and(eq(payslips.sipId, sipId), ne(payrollRuns.status, 'draft'), gte(payrollRuns.periodMonth, taxYearStart(month)), lt(payrollRuns.periodMonth, month)));
  let taxableSoFar = 0;
  let taxSoFar = 0;
  for (const r of rows) {
    // payslips from before tax was worked on a stored figure were taxed on A + B
    taxableSoFar += (r.snapshot as PayslipSnapshot).taxable ?? r.grossA + r.totalB;
    taxSoFar += r.tax;
  }
  return { taxableSoFar, taxSoFar, monthsLeft: monthsToTaxYearEnd(month) };
}

/* ------------------------------------------------------------------ */
/* Eligibility                                                          */
/* ------------------------------------------------------------------ */

export interface Skipped {
  sipId: string;
  name: string;
  reason: string;
}

/**
 * Who gets a payslip for a month: active employees who joined by month end
 * and have a salary structure effective by month end. Pending hires and
 * active staff without a structure are returned as skipped.
 */
export async function eligibleFor(tx: DbOrTx, month: string): Promise<{ sipIds: string[]; skipped: Skipped[] }> {
  const { start, end } = monthBounds(month);
  const rows = await tx
    .select({
      sipId: employees.sipId,
      firstName: employees.firstName,
      middleInitial: employees.middleInitial,
      lastName: employees.lastName,
      status: employees.status,
      hasStructure: sql<boolean>`exists (select 1 from salary_structures ss where ss.sip_id = "employees"."sip_id" and ss.effective_from <= ${end})`,
    })
    .from(employees)
    .where(
      and(
        lte(employees.dateOfJoining, end),
        or(
          inArray(employees.status, ['active', 'pending']),
          // someone who left during (or after) this month is still paid for the days worked
          and(eq(employees.status, 'inactive'), sql`(${employees.deactivatedAt} at time zone ${config.TZ_BUSINESS})::date >= ${start}::date`),
        ),
      ),
    )
    .orderBy(asc(employees.sipId));
  const sipIds: string[] = [];
  const skipped: Skipped[] = [];
  for (const r of rows) {
    const name = fullName(r);
    if (r.status === 'pending') skipped.push({ sipId: r.sipId, name, reason: 'Pending activation' });
    else if (!r.hasStructure) skipped.push({ sipId: r.sipId, name, reason: 'No salary structure' });
    else sipIds.push(r.sipId);
  }
  return { sipIds, skipped };
}

/* ------------------------------------------------------------------ */
/* Compute one payslip                                                  */
/* ------------------------------------------------------------------ */

export interface PayslipSnapshot {
  name: string;
  departmentName: string | null;
  designationTitle: string | null;
  employmentStatus: string;
  dateOfJoining: string;
  bankName: string | null;
  accountNo: string | null;
  cnic: string | null;
  basis: 'calendar' | 'working';
  calendarDays: number;
  workingDays: number;
  daysOfMonth: number;
  periods: EngineResult['periods'];
  warnings: string[];
  /** confirmed sales this month and the incentive they earned, when any */
  sales?: { closer: number; fronter: number; closerIncentive: number; fronterIncentive: number };
  /** the client-wise rewards and the cancelled-sale deduction, each with its working */
  rewards?: RewardDetail[];
  /** pay that tax was worked on this month */
  taxable?: number;
  medicalExempt?: number;
  /** the yearly tax working, when that method was used */
  taxWorking?: EngineResult['taxWorking'];
  /** attendance this month and the days of pay it cost, when the company cuts pay for it */
  attendance?: EngineResult['attendanceCut'];
  /** paid leave the absences use up, by leave type; taken from the balance when the run is approved */
  leaveUsed?: Array<{ leaveTypeId: number; name: string; days: number }>;
  /** the person's loan or advance: what was owed, what this payslip takes and what is left */
  loan?: LoanOnPayslip;
}

export interface LoanOnPayslip {
  /** owed before this payslip */
  balanceBefore: number;
  /** taken from this payslip */
  deducted: number;
  /** still owed after this payslip */
  balanceAfter: number;
  /** the agreed monthly installment */
  installment: number;
  /** the loans and advances given, newest first (five at most) */
  given: Array<{ type: 'loan' | 'advance'; amount: number; date: string; note: string | null }>;
}

/** The loans and advances given to a person, newest first. */
async function loansGiven(tx: DbOrTx, sipId: string): Promise<LoanOnPayslip['given']> {
  const rows = await tx
    .select({ type: loansAdvances.entryType, amount: loansAdvances.amount, date: loansAdvances.entryDate, note: loansAdvances.note })
    .from(loansAdvances)
    .where(and(eq(loansAdvances.sipId, sipId), inArray(loansAdvances.entryType, ['loan', 'advance'])))
    .orderBy(desc(loansAdvances.id))
    .limit(5);
  return rows.map((r) => ({ type: r.type as 'loan' | 'advance', amount: r.amount, date: r.date, note: r.note }));
}

type Run = typeof payrollRuns.$inferSelect;

/** Computes and stores the payslip for one employee in a draft run. Manual lines are kept. */
export async function computeAndSave(
  tx: DbOrTx,
  run: Run,
  sipId: string,
  ctx: PayrollContext,
  /** unpaid leave days this month; looked up with unpaidDaysByMonth when omitted */
  unpaidDays?: number,
  /** the month's counted sales and client rewards; looked up when omitted */
  saleRewards?: PersonRewards,
  /** the month's attendance; looked up when omitted and the company cuts pay for it */
  attendance?: EngineAttendance,
): Promise<{ payslipId: number; result: EngineResult }> {
  const { end } = monthBounds(run.periodMonth);
  const [emp] = await tx
    .select({ e: employees, departmentName: departments.name, designationTitle: designations.title })
    .from(employees)
    .leftJoin(departments, eq(employees.departmentId, departments.id))
    .leftJoin(designations, eq(employees.designationId, designations.id))
    .where(eq(employees.sipId, sipId));
  if (!emp) throw new Error(`employee ${sipId} not found`);

  const structures = await tx
    .select()
    .from(salaryStructures)
    .where(and(eq(salaryStructures.sipId, sipId), lte(salaryStructures.effectiveFrom, end)))
    .orderBy(asc(salaryStructures.effectiveFrom));
  const unpaid = unpaidDays ?? (await unpaidDaysByMonth(tx, run.periodMonth, [sipId])).get(sipId) ?? 0;
  const loan = await loanPosition(tx, sipId);
  const rewards = saleRewards ?? (await rewardsFor(tx, run.periodMonth, ctx.incentives, [sipId])).get(sipId);
  const counts = rewards?.counts;
  const pays = ctx.incentives.includeInPayroll;
  const att = ctx.payroll.attendance?.enabled ? (attendance ?? (await attendanceCounts(tx, run.periodMonth, [sipId])).get(sipId) ?? null) : null;
  const taxYear = ctx.payroll.taxMethod === 'monthly' ? null : await taxYearSoFar(tx, run.periodMonth, sipId);
  // absences use up paid leave first: the engine needs to know how much is left
  const leaveLeft = att && ctx.payroll.attendance.useLeaveFirst !== false && ctx.payroll.attendance.adjustmentDays == null && (att.absent > 0 || att.halfDays > 0) ? await paidBalances(tx, sipId) : [];
  if (att) att.leaveBalance = leaveLeft.reduce((n, b) => n + Math.floor(b.balance * 2) / 2, 0);

  const [existing] = await tx.select().from(payslips).where(and(eq(payslips.runId, run.id), eq(payslips.sipId, sipId)));
  const manual = existing
    ? await tx
        .select()
        .from(payslipLines)
        .where(and(eq(payslipLines.payslipId, existing.id), eq(payslipLines.isManual, true)))
        .orderBy(asc(payslipLines.sortOrder), asc(payslipLines.id))
    : [];

  // the deactivation date (in business time) is the last paid day
  const lastWorkingDay =
    emp.e.status === 'inactive' && emp.e.deactivatedAt
      ? new Intl.DateTimeFormat('en-CA', { timeZone: config.TZ_BUSINESS }).format(emp.e.deactivatedAt)
      : null;
  const result = computePayslip({
    month: run.periodMonth,
    dateOfJoining: emp.e.dateOfJoining,
    lastWorkingDay,
    structures,
    unpaidDays: unpaid,
    settings: ctx.payroll,
    weekendDays: weekendOn(ctx.leave, monthBounds(run.periodMonth).start),
    holidays: ctx.leave.holidays,
    loan,
    manualLines: manual.map((l) => ({ section: l.section as 'B' | 'C', component: l.component, amount: l.amount })),
    autoAdditions: incentiveAdditions(counts, planFor(ctx.incentives, sipId), rewards),
    autoDeductions: pays && rewards && rewards.deduction > 0 ? [{ component: CANCELLED_COMPONENT, amount: rewards.deduction }] : [],
    attendance: att,
    taxYear,
  });
  const earned = incentiveOf(counts, planFor(ctx.incentives, sipId));
  const loanTaken = result.lines.filter((l) => l.section === 'C' && l.component === 'Loan / advance').reduce((n, l) => n + l.amount, 0);
  const loanInfo: LoanOnPayslip | null =
    loan.balance > 0 || loanTaken > 0
      ? { balanceBefore: loan.balance, deducted: loanTaken, balanceAfter: Math.max(0, loan.balance - loanTaken), installment: loan.installment, given: await loansGiven(tx, sipId) }
      : null;

  const snapshot: PayslipSnapshot = {
    name: fullName(emp.e),
    departmentName: emp.departmentName,
    designationTitle: emp.designationTitle,
    employmentStatus: emp.e.employmentStatus,
    dateOfJoining: emp.e.dateOfJoining,
    bankName: emp.e.bankName,
    accountNo: emp.e.accountNo,
    cnic: emp.e.cnic,
    basis: result.basis,
    calendarDays: result.calendarDays,
    workingDays: result.workingDays,
    daysOfMonth: result.daysOfMonth,
    periods: result.periods,
    warnings: result.warnings,
    taxable: result.taxable,
    medicalExempt: result.medicalExempt,
    taxWorking: result.taxWorking,
    ...(att ? { attendance: result.attendanceCut } : {}),
    ...(loanInfo ? { loan: loanInfo } : {}),
    ...(result.attendanceCut.leaveDays > 0 ? { leaveUsed: splitOverTypes(result.attendanceCut.leaveDays, leaveLeft) } : {}),
    ...(counts && (counts.closer || counts.fronter)
      ? {
          sales: {
            closer: counts.closer,
            fronter: counts.fronter,
            closerIncentive: ctx.incentives.includeInPayroll ? earned.closer.amount : 0,
            fronterIncentive: ctx.incentives.includeInPayroll ? earned.fronter.amount : 0,
          },
        }
      : {}),
    ...(pays && rewards && rewards.details.length ? { rewards: rewards.details } : {}),
  };
  const values = {
    currentSalaryDays: result.currentSalaryDays,
    newSalaryDays: result.newSalaryDays,
    notJoinedDays: result.notJoinedDays,
    unpaidDays: result.unpaidDays,
    grossA: result.grossA,
    totalAdditionsB: result.totalB,
    totalDeductionsC: result.totalC,
    netTotal: result.net,
    snapshot,
    computedAt: new Date(),
  };

  let payslipId: number;
  if (existing) {
    payslipId = existing.id;
    await tx.update(payslips).set(values).where(eq(payslips.id, payslipId));
    await tx.delete(payslipLines).where(and(eq(payslipLines.payslipId, payslipId), eq(payslipLines.isManual, false)));
  } else {
    const [row] = await tx.insert(payslips).values({ runId: run.id, sipId, ...values }).returning({ id: payslips.id });
    payslipId = row.id;
  }
  const auto = result.lines.filter((l) => !l.isManual);
  if (auto.length) {
    await tx.insert(payslipLines).values(auto.map((l) => ({ payslipId, section: l.section, component: l.component, amount: l.amount, isManual: false, sortOrder: l.sortOrder })));
  }
  return { payslipId, result };
}

/**
 * Recomputes a draft run: every eligible employee gets a fresh payslip
 * (manual lines kept), payslips of people no longer eligible are removed.
 */
export async function computeRun(
  tx: DbOrTx,
  run: Run,
): Promise<{ count: number; skipped: Skipped[]; removed: Skipped[]; negative: Array<{ sipId: string; name: string; net: number }> }> {
  const ctx = await loadContext(tx);
  const { sipIds, skipped } = await eligibleFor(tx, run.periodMonth);
  const negative: Array<{ sipId: string; name: string; net: number }> = [];
  const unpaid = sipIds.length ? await unpaidDaysByMonth(tx, run.periodMonth, sipIds) : new Map<string, number>();
  const sold = await rewardsFor(tx, run.periodMonth, ctx.incentives, sipIds);
  const seen = ctx.payroll.attendance?.enabled ? await attendanceCounts(tx, run.periodMonth, sipIds) : new Map<string, EngineAttendance>();
  for (const sipId of sipIds) {
    const { result } = await computeAndSave(tx, run, sipId, ctx, unpaid.get(sipId) ?? 0, sold.get(sipId) ?? { counts: { closer: 0, fronter: 0 }, additions: [], deduction: 0, details: [] }, seen.get(sipId));
    if (result.net < 0) negative.push({ sipId, name: '', net: result.net });
  }
  const stale = await tx
    .select({ id: payslips.id, sipId: payslips.sipId, snapshot: payslips.snapshot })
    .from(payslips)
    .where(eq(payslips.runId, run.id));
  const keep = new Set(sipIds);
  const removed: Skipped[] = [];
  for (const s of stale) {
    if (keep.has(s.sipId)) continue;
    await tx.delete(payslips).where(eq(payslips.id, s.id));
    removed.push({ sipId: s.sipId, name: (s.snapshot as PayslipSnapshot).name ?? s.sipId, reason: 'No longer eligible' });
  }
  if (negative.length) {
    const names = await tx.select({ sipId: payslips.sipId, snapshot: payslips.snapshot }).from(payslips).where(eq(payslips.runId, run.id));
    const byId = new Map(names.map((n) => [n.sipId, (n.snapshot as PayslipSnapshot).name]));
    for (const n of negative) n.name = byId.get(n.sipId) ?? n.sipId;
  }
  const { start, end } = monthBounds(run.periodMonth);
  const working = workingDaysBetween(start, end, weekendOn(ctx.leave, start), ctx.leave.holidays);
  await tx.update(payrollRuns).set({ workingDays: working, updatedAt: new Date() }).where(eq(payrollRuns.id, run.id));
  return { count: sipIds.length, skipped, removed, negative };
}

/** Section totals and headcount for a set of runs. */
export async function runTotals(tx: DbOrTx, runIds: number[]) {
  if (runIds.length === 0) return new Map<number, { headcount: number; a: number; b: number; c: number; net: number }>();
  const rows = await tx
    .select({
      runId: payslips.runId,
      headcount: sql<number>`count(*)::int`,
      a: sql<number>`coalesce(sum(${payslips.grossA}), 0)::int`,
      b: sql<number>`coalesce(sum(${payslips.totalAdditionsB}), 0)::int`,
      c: sql<number>`coalesce(sum(${payslips.totalDeductionsC}), 0)::int`,
      net: sql<number>`coalesce(sum(${payslips.netTotal}), 0)::int`,
    })
    .from(payslips)
    .where(inArray(payslips.runId, runIds))
    .groupBy(payslips.runId);
  return new Map(rows.map((r) => [r.runId, r]));
}

/** '2026-07-16' → 'Jul 16, 2026' for audit summaries */
export function dateLabel(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return `${MONTHS[m - 1].slice(0, 3)} ${d}, ${y}`;
}

/* ------------------------------------------------------------------ */
/* Run lifecycle: routes and seed scripts call these in a transaction  */
/* ------------------------------------------------------------------ */

/** Who is acting: the user's id (null for a seed or system script) and IP. */
export type PayrollActor = { userId: number | null; ip?: string | null };

type Totals = { headcount: number; a: number; b: number; c: number; net: number };

export function runOut(run: Run, t?: Totals) {
  return {
    id: run.id,
    periodMonth: run.periodMonth,
    status: run.status,
    daysOfMonth: run.daysOfMonth,
    workingDays: run.workingDays,
    notes: run.notes,
    createdAt: run.createdAt,
    approvedAt: run.approvedAt,
    paidAt: run.paidAt,
    headcount: t?.headcount ?? 0,
    totalA: t?.a ?? 0,
    totalB: t?.b ?? 0,
    totalC: t?.c ?? 0,
    totalNet: t?.net ?? 0,
  };
}

export type RunSummary = ReturnType<typeof runOut>;

/**
 * Creates the draft run for a month ('YYYY-MM') and computes every eligible
 * payslip. Writes the audit row and notifies payroll.approve holders (not the
 * actor). Throws ConflictError if the month already has a run.
 * Call inside db.transaction.
 */
export async function createRun(
  tx: DbOrTx,
  month: string,
  actor: PayrollActor,
  notes?: string | null,
): Promise<{ run: RunSummary; skipped: Skipped[]; negative: Array<{ sipId: string; name: string; net: number }> }> {
  const label = monthLabel(month);
  const [dupe] = await tx.select({ id: payrollRuns.id }).from(payrollRuns).where(eq(payrollRuns.periodMonth, month));
  if (dupe) throw new ConflictError(`A payroll run for ${label} already exists`);
  const leave = await getSetting(tx, 'leave');
  const { start, end } = monthBounds(month);
  const [run] = await tx
    .insert(payrollRuns)
    .values({
      periodMonth: month,
      daysOfMonth: daysInMonth(month),
      workingDays: workingDaysBetween(start, end, weekendOn(leave, start), leave.holidays),
      notes: notes ?? null,
      createdBy: actor.userId,
    })
    .returning();
  const result = await computeRun(tx, run);
  await writeAudit(tx, actor, {
    action: 'create',
    entity: 'payroll_run',
    entityId: run.id,
    summary: `created the ${label} payroll run`,
    after: { periodMonth: run.periodMonth, payslips: result.count, skipped: result.skipped.length },
  });
  const approvers = await userIdsWithPermission(tx, 'payroll.approve');
  await notify(
    tx,
    approvers.filter((u) => u !== actor.userId),
    { title: `${label} payroll run is ready for review`, body: `${result.count} payslips in draft`, link: `/payroll/runs/${run.id}` },
  );
  const totals = await runTotals(tx, [run.id]);
  return { run: runOut(run, totals.get(run.id)), skipped: result.skipped, negative: result.negative };
}

async function lockRun(tx: DbOrTx, id: number): Promise<Run> {
  const [run] = await tx.select().from(payrollRuns).where(eq(payrollRuns.id, id)).for('update');
  if (!run) throw new NotFoundError('Payroll run not found');
  return run;
}

/**
 * Approves a draft run. Refuses negative nets, writes a loan `deduction` row
 * (with run_id and the new balance) for each payslip's loan installment, and
 * locks the run. Call inside db.transaction.
 */
/** Thrown to undo the trial recompute in draftIsStale. */
class TrialRollback extends Error {}

/**
 * What a fresh compute would change in a draft run, as a short description,
 * or null when nothing would. Leaves the run exactly as it was.
 */
async function draftIsStale(tx: DbOrTx, run: Run, slips: Array<typeof payslips.$inferSelect>): Promise<string | null> {
  const before = new Map(slips.map((s) => [s.sipId, s.netTotal]));
  let changed: string | null = null;
  try {
    await tx.transaction(async (sp) => {
      await computeRun(sp, run);
      const after = await sp.select({ sipId: payslips.sipId, net: payslips.netTotal, snapshot: payslips.snapshot }).from(payslips).where(eq(payslips.runId, run.id));
      const diffs = after.filter((a) => before.get(a.sipId) !== a.net);
      const added = after.length - slips.length;
      if (diffs.length || added) {
        const first = diffs[0] ? (diffs[0].snapshot as PayslipSnapshot).name : null;
        changed = first ? `${diffs.length} payslip${diffs.length === 1 ? '' : 's'}, e.g. ${first}` : `${Math.abs(added)} payslip(s) added or removed`;
      }
      throw new TrialRollback();
    });
  } catch (err) {
    if (!(err instanceof TrialRollback)) throw err;
  }
  return changed;
}

export async function approveRun(tx: DbOrTx, runId: number, actor: PayrollActor): Promise<{ run: RunSummary }> {
  const run = await lockRun(tx, runId);
  const label = monthLabel(run.periodMonth);
  if (run.status !== 'draft') throw new ConflictError(`The ${label} run is ${run.status} and cannot be changed`);
  const slips = await tx.select().from(payslips).where(eq(payslips.runId, runId));
  if (slips.length === 0) throw new ValidationError(`The ${label} run has no payslips`);
  const neg = slips.filter((s) => s.netTotal < 0);
  if (neg.length) {
    const names = neg.map((s) => (s.snapshot as PayslipSnapshot).name).join(', ');
    throw new ValidationError(`Net pay is negative for ${names}. Fix their deductions before approving`);
  }
  // Salary, leave or loans may have changed since the draft was computed.
  // Recompute in a savepoint, compare, and roll it back: approval only ever
  // freezes the figures someone actually reviewed.
  const stale = await draftIsStale(tx, run, slips);
  if (stale) {
    throw new ConflictError(`Salary, leave, loan, sales or attendance records changed since the ${label} run was computed (${stale}). Recompute, review, then approve`);
  }
  const loans = await tx
    .select({ amount: payslipLines.amount, sipId: payslips.sipId, snapshot: payslips.snapshot })
    .from(payslipLines)
    .innerJoin(payslips, eq(payslipLines.payslipId, payslips.id))
    .where(and(eq(payslips.runId, runId), eq(payslipLines.component, 'Loan / advance'), eq(payslipLines.isManual, false)));
  const { end } = monthBounds(run.periodMonth);
  for (const l of loans) {
    const pos = await loanPosition(tx, l.sipId);
    if (l.amount > pos.balance) {
      throw new ValidationError(
        `The loan balance of ${(l.snapshot as PayslipSnapshot).name} is now ${pkr(pos.balance)}, below the ${pkr(l.amount)} deduction. Recompute the run first`,
      );
    }
    await tx.insert(loansAdvances).values({
      sipId: l.sipId,
      entryType: 'deduction',
      amount: -l.amount,
      entryDate: end,
      runId,
      note: `${label} payroll`,
      balanceAfter: pos.balance - l.amount,
      createdBy: actor.userId,
    });
  }
  // absences that used up paid leave: take the days from the balance now
  let leaveRows = 0;
  for (const slip of slips) {
    for (const u of (slip.snapshot as PayslipSnapshot).leaveUsed ?? []) {
      const row = await appendLedger(tx, {
        sipId: slip.sipId,
        leaveTypeId: u.leaveTypeId,
        entryType: 'adjustment',
        days: -u.days,
        entryDate: end,
        reference: runLeaveRef(runId),
        note: `Absent in ${label} with no leave applied: taken from ${u.name} leave by payroll`,
        createdBy: actor.userId,
      });
      if (row) leaveRows++;
    }
  }
  const [after] = await tx
    .update(payrollRuns)
    .set({ status: 'approved', approvedBy: actor.userId, approvedAt: new Date(), updatedAt: new Date() })
    .where(eq(payrollRuns.id, runId))
    .returning();
  await writeAudit(tx, actor, {
    action: 'approve',
    entity: 'payroll_run',
    entityId: runId,
    summary: `approved the ${label} payroll run`,
    before: { status: run.status },
    after: { status: after.status, payslips: slips.length, loanDeductions: loans.length, leaveEntries: leaveRows },
  });
  const totals = await runTotals(tx, [runId]);
  return { run: runOut(after, totals.get(runId)) };
}

/** Marks an approved run as paid and notifies each employee. Call inside db.transaction. */
export async function markRunPaid(tx: DbOrTx, runId: number, actor: PayrollActor): Promise<{ run: RunSummary }> {
  const run = await lockRun(tx, runId);
  if (run.status !== 'approved') throw new ConflictError('Only an approved run can be marked as paid');
  const label = monthLabel(run.periodMonth);
  const [after] = await tx
    .update(payrollRuns)
    .set({ status: 'paid', paidAt: new Date(), updatedAt: new Date() })
    .where(eq(payrollRuns.id, runId))
    .returning();
  await writeAudit(tx, actor, {
    action: 'pay',
    entity: 'payroll_run',
    entityId: runId,
    summary: `marked the ${label} payroll run as paid`,
    before: { status: run.status },
    after: { status: after.status },
  });
  const slips = await tx.select({ id: payslips.id, sipId: payslips.sipId }).from(payslips).where(eq(payslips.runId, runId));
  for (const s of slips) {
    const uid = await userIdForSip(tx, s.sipId);
    if (uid) await notify(tx, [uid], { title: `Your ${label} payslip is ready`, link: `/payroll/payslips/${s.id}` });
  }
  const totals = await runTotals(tx, [runId]);
  return { run: runOut(after, totals.get(runId)) };
}
