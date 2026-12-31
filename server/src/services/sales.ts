/**
 * Database side of sales: monthly counts per person and role, the client-wise
 * rewards, and which months are closed because their payroll is approved or paid.
 */
import { and, asc, eq, gte, inArray, isNotNull, lte, ne, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { employees, payrollRuns, perkAwards, sales } from '../db/schema.js';
import { monthBounds } from '../lib/dates.js';
import { computeRewards, countedSales, REWARD_COMPONENT, ruleFor, saleState, type GivenAward, type PersonRewards, type RewardSale, type RoleCounts, type SaleState } from './clientRewards.js';
import { managementDetails, type ActiveSales } from './managementPerks.js';
import { computeIncentive, planFor, ROLE_COMPONENT, SALE_ROLES, type IncentiveResult, type SaleRole } from './incentives.js';
import { getSetting, type IncentiveSettings } from './settings.js';

export type { RoleCounts } from './clientRewards.js';

/** How many months before the payroll month cancellations and first payments are still looked at. */
const LOOKBACK_MONTHS = 6;

function monthsBack(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 - n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Confirmed sales per person from `fromMonth` to the end of `month`, as the reward rules see them. */
async function rewardSales(tx: DbOrTx, fromMonth: string, month: string, sipIds?: string[]): Promise<Map<string, RewardSale[]>> {
  const out = new Map<string, RewardSale[]>();
  if (sipIds && sipIds.length === 0) return out;
  const rows = await tx
    .select({
      id: sales.id,
      sipId: sales.sipId,
      role: sales.role,
      saleDate: sales.saleDate,
      source: sales.source,
      context: sales.context,
      externalRef: sales.externalRef,
      amount: sales.amount,
      client: sales.client,
      discount: sales.discount,
      downPayment: sales.downPayment,
      cancelledOn: sales.cancelledOn,
      firstPaymentOn: sales.firstPaymentOn,
    })
    .from(sales)
    .where(and(eq(sales.status, 'confirmed'), gte(sales.saleDate, monthBounds(fromMonth).start), lte(sales.saleDate, monthBounds(month).end)));
  // a fronter credit carries no value of its own: it takes the value of the sale it led to
  const ref = (r: { source: string; context: string; externalRef: string | null }) => (r.externalRef ? `${r.source}\u0000${r.context}\u0000${r.externalRef}` : null);
  const valueOf = new Map<string, number>();
  for (const r of rows) if (r.role === 'closer' && r.amount != null && ref(r)) valueOf.set(ref(r)!, r.amount);
  const wanted = sipIds ? new Set(sipIds) : null;
  for (const r of rows) {
    if (r.role !== 'closer' && r.role !== 'fronter') continue;
    if (wanted && !wanted.has(r.sipId)) continue;
    const list = out.get(r.sipId) ?? [];
    list.push({
      id: r.id,
      sipId: r.sipId,
      role: r.role,
      saleDate: r.saleDate,
      client: r.client,
      value: r.amount ?? (ref(r) ? valueOf.get(ref(r)!) ?? null : null),
      discount: r.discount,
      downPayment: r.downPayment,
      cancelledOn: r.cancelledOn,
      firstPaymentOn: r.firstPaymentOn,
    });
    out.set(r.sipId, list);
  }
  return out;
}

/** Sales per person and role in a month ('YYYY-MM') that count for the incentive. */
export async function salesCounts(tx: DbOrTx, month: string, sipIds?: string[]): Promise<Map<string, RoleCounts>> {
  const { rules } = await getSetting(tx, 'saleRewards');
  const plan = await getSetting(tx, 'incentives');
  const out = new Map<string, RoleCounts>();
  for (const [sipId, list] of await rewardSales(tx, month, month, sipIds)) out.set(sipId, countedSales(month, list, rules, planFor(plan, sipId)));
  return out;
}

/** Each person's counted sales, client rewards and cancelled-sale deduction for the payroll of a month. `plan` is the whole setting: each person is worked by their own structure. */
export async function rewardsFor(tx: DbOrTx, month: string, plan: IncentiveSettings, sipIds?: string[]): Promise<Map<string, PersonRewards>> {
  const settings = await getSetting(tx, 'saleRewards');
  const out = new Map<string, PersonRewards>();
  if (sipIds && sipIds.length === 0) return out;
  // prizes HR gave for this month, per person
  const given = new Map<string, GivenAward[]>();
  const rows = await tx
    .select()
    .from(perkAwards)
    .where(sipIds ? and(eq(perkAwards.month, month), inArray(perkAwards.sipId, sipIds)) : eq(perkAwards.month, month));
  for (const a of rows) given.set(a.sipId, [...(given.get(a.sipId) ?? []), { name: a.name, place: a.place, amount: a.amount, minSales: a.minSales, note: a.note }]);
  const sold = await rewardSales(tx, monthsBack(month, LOOKBACK_MONTHS), month, sipIds);
  // a person with a prize and no sales still gets it worked (and refused, when it has a bench)
  for (const sipId of new Set([...sold.keys(), ...given.keys()])) {
    out.set(sipId, computeRewards(month, sold.get(sipId) ?? [], planFor(plan, sipId), settings, given.get(sipId)));
  }
  // management perks: named people are paid on the active sales of others
  const perks = (settings.management ?? []).filter((p) => p.enabled && p.sipIds.length > 0);
  if (perks.length) {
    const active = await activeSales(tx, month);
    const team = perks.some((p) => p.of === 'team') ? await teams(tx) : new Map<string, string[]>();
    const wanted = sipIds ? new Set(sipIds) : null;
    for (const sipId of new Set(perks.flatMap((p) => p.sipIds))) {
      if (wanted && !wanted.has(sipId)) continue;
      const details = managementDetails(perks, sipId, active, (lead) => team.get(lead) ?? []);
      if (!details.length) continue;
      const mine = out.get(sipId) ?? { counts: { closer: 0, fronter: 0 }, additions: [], deduction: 0, details: [] };
      const total = details.reduce((n, d) => n + d.amount, 0);
      const line = mine.additions.find((a) => a.component === REWARD_COMPONENT.management);
      if (line) line.amount += total;
      else mine.additions.push({ component: REWARD_COMPONENT.management, amount: total });
      mine.details.push(...details);
      out.set(sipId, mine);
    }
  }
  return out;
}

/** Confirmed sales of the month not cancelled by its end, per person and role. */
async function activeSales(tx: DbOrTx, month: string): Promise<ActiveSales> {
  const { start, end } = monthBounds(month);
  const rows = await tx
    .select({ sipId: sales.sipId, role: sales.role, n: sql<number>`count(*)::int` })
    .from(sales)
    .where(and(eq(sales.status, 'confirmed'), gte(sales.saleDate, start), lte(sales.saleDate, end), sql`(${sales.cancelledOn} is null or ${sales.cancelledOn} > ${end})`))
    .groupBy(sales.sipId, sales.role);
  const out: ActiveSales = new Map();
  for (const r of rows) {
    if (r.role !== 'closer' && r.role !== 'fronter') continue;
    const c = out.get(r.sipId) ?? { closer: 0, fronter: 0 };
    c[r.role] = r.n;
    out.set(r.sipId, c);
  }
  return out;
}

/** Who reports to whom: a team lead's SIP ID to the people who are not inactive under them. */
async function teams(tx: DbOrTx): Promise<Map<string, string[]>> {
  const rows = await tx.select({ sipId: employees.sipId, lead: employees.managerSipId }).from(employees).where(and(isNotNull(employees.managerSipId), ne(employees.status, 'inactive')));
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.lead!, [...(out.get(r.lead!) ?? []), r.sipId]);
  return out;
}

export interface SaleLine {
  id: number;
  role: SaleRole;
  saleDate: string;
  reference: string | null;
  client: string | null;
  amount: number | null;
  cancelledOn: string | null;
  /** what the payroll of the month does with it */
  state: SaleState;
  /** the month it was sold in, against the payroll month */
  of: 'current' | 'last' | 'earlier';
}

/**
 * One person's sales as the payroll of `month` sees them: every sale of the
 * month and of the month before, and any older one taken back in the month.
 */
export async function saleBreakdown(tx: DbOrTx, month: string, sipId: string, plan: IncentiveSettings): Promise<SaleLine[]> {
  const { rules } = await getSetting(tx, 'saleRewards');
  const own = planFor(plan, sipId);
  const cur = monthBounds(month);
  const last = monthBounds(monthsBack(month, 1));
  const list = (await rewardSales(tx, monthsBack(month, LOOKBACK_MONTHS), month, [sipId])).get(sipId) ?? [];
  if (!list.length) return [];
  const text = await tx
    .select({ id: sales.id, reference: sales.reference, externalRef: sales.externalRef })
    .from(sales)
    .where(inArray(sales.id, list.map((s) => s.id)))
    .orderBy(asc(sales.id));
  const refOf = new Map(text.map((t) => [t.id, t.reference ?? t.externalRef]));
  const out: SaleLine[] = [];
  for (const s of list) {
    const state = saleState(s, ruleFor(s, rules), month, own);
    const of = s.saleDate >= cur.start ? 'current' : s.saleDate >= last.start ? 'last' : 'earlier';
    if (of === 'earlier' && state !== 'takenBack') continue;
    out.push({ id: s.id, role: s.role, saleDate: s.saleDate, reference: refOf.get(s.id) ?? null, client: s.client, amount: s.value, cancelledOn: s.cancelledOn, state, of });
  }
  return out.sort((a, b) => b.saleDate.localeCompare(a.saleDate) || b.id - a.id);
}

export interface PersonIncentive {
  closer: IncentiveResult;
  fronter: IncentiveResult;
  total: number;
}

export function incentiveOf(counts: RoleCounts | undefined, plan: IncentiveSettings): PersonIncentive {
  const closer = computeIncentive(counts?.closer ?? 0, plan.closer, counts?.days?.closer);
  const fronter = computeIncentive(counts?.fronter ?? 0, plan.fronter, counts?.days?.fronter);
  return { closer, fronter, total: closer.amount + fronter.amount };
}

/** The payslip lines (section B) for a person's incentive and rewards; empty when payroll should not include them. */
export function incentiveAdditions(counts: RoleCounts | undefined, plan: IncentiveSettings, rewards?: PersonRewards) {
  if (!plan.includeInPayroll) return [];
  const p = incentiveOf(counts, plan);
  return [
    ...SALE_ROLES.filter((r) => p[r].amount > 0).map((r: SaleRole) => ({ component: ROLE_COMPONENT[r], amount: p[r].amount })),
    ...(rewards?.additions ?? []),
  ];
}

/** Months ('YYYY-MM') whose payroll is approved or paid: their sales no longer change. */
export async function closedMonths(tx: DbOrTx): Promise<Set<string>> {
  const rows = await tx
    .select({ month: payrollRuns.periodMonth })
    .from(payrollRuns)
    .where(inArray(payrollRuns.status, ['approved', 'paid']));
  return new Set(rows.map((r) => r.month));
}
