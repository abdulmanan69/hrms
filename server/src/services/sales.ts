/**
 * Database side of sales: monthly counts per person and role, the client-wise
 * rewards, and which months are closed because their payroll is approved or paid.
 */
import { and, eq, gte, inArray, lte } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { payrollRuns, perkAwards, sales } from '../db/schema.js';
import { monthBounds } from '../lib/dates.js';
import { computeRewards, countedSales, type GivenAward, type PersonRewards, type RewardSale, type RoleCounts } from './clientRewards.js';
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
  return out;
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
