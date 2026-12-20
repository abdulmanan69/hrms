/**
 * Client-wise sales rewards on top of the normal incentive. Pure: no database.
 *
 * A rule says which sales it covers (one client or all, one role or both,
 * named people or everyone) and what those sales earn. Each sale follows one
 * rule: the most specific that covers it (named people beat everyone, one
 * client beats all clients, one role beats both). A sale no rule covers
 * counts as before, also when it is cancelled.
 *
 * For the payroll of month M, per rule and role:
 *
 *   this month's sales
 *     percent    rewardPct % of the normal incentive, for the share these
 *                sales have in the person's counted sales
 *     gross      an amount by the number of sales made (cancelled included)
 *     discount   an amount per sale by the discount given (when the rule
 *                pays it on this month's sales)
 *
 *   earlier sales
 *     discount   the same, on last month's sales (when the rule says so)
 *     dpPercent  an amount per sale by its down payment as a % of the sale
 *                value, in the month the first monthly payment is received
 *     dpTarget   an amount by the total down payment of last month's sales
 *     cancelled  a sale of an earlier month cancelled in M within the rule's
 *                days limit: the incentive it earned is taken back
 *
 * A sale cancelled within the days limit in its own month does not count for
 * that month. A sale cancelled after the limit keeps what it earned.
 */
import { monthBounds, monthOf } from '../lib/dates.js';
import { computeIncentive, SALE_ROLES, type SaleRole } from './incentives.js';
import type { DiscountTier, IncentiveSettings, RewardRule, RewardSettings, RewardTier } from './settings.js';

/** Sales in the month per role; `days` holds the count of each day that had sales (for plans that pay per day). */
export type RoleCounts = Record<SaleRole, number> & { days?: Record<SaleRole, number[]> };

/** One confirmed sale credit, as the rules see it. */
export interface RewardSale {
  id: number;
  sipId: string;
  role: SaleRole;
  saleDate: string;
  client: string | null;
  /** the sale's value; for a fronter credit, the value of the sale it led to */
  value: number | null;
  discount: number | null;
  downPayment: number | null;
  cancelledOn: string | null;
  firstPaymentOn: string | null;
}

export type RewardKind = 'percent' | 'gross' | 'discount' | 'dpPercent' | 'dpTarget' | 'cancelled';

export interface RewardDetail {
  kind: RewardKind;
  /** the rule's name; empty for cancelled sales */
  rule: string;
  role: SaleRole;
  /** what the amount was worked from, in words */
  basis: string;
  /** PKR; a cancelled-sales row is the amount taken back */
  amount: number;
}

export interface PersonRewards {
  /** this month's sales that count for the normal incentive */
  counts: RoleCounts;
  /** payslip lines for section B */
  additions: Array<{ component: string; amount: number }>;
  /** incentive of earlier sales cancelled this month, for section C */
  deduction: number;
  details: RewardDetail[];
}

export const REWARD_COMPONENT: Record<Exclude<RewardKind, 'cancelled'>, string> = {
  percent: 'Client reward',
  gross: 'Gross sales reward',
  discount: 'Discount reward',
  dpPercent: 'Down payment reward',
  dpTarget: 'Down payment reward',
};
export const CANCELLED_COMPONENT = 'Cancelled sales';

const same = (a: string | null, b: string) => (a ?? '').trim().toLowerCase() === b.trim().toLowerCase();

/** The rule a sale follows: the most specific enabled rule that covers it, null when none does. */
export function ruleFor(sale: Pick<RewardSale, 'sipId' | 'role' | 'client'>, rules: RewardRule[]): RewardRule | null {
  let best: RewardRule | null = null;
  let bestScore = -1;
  for (const r of rules) {
    if (!r.enabled) continue;
    if (r.client.trim() && !same(sale.client, r.client)) continue;
    if (r.role !== 'all' && r.role !== sale.role) continue;
    if (r.sipIds.length && !r.sipIds.includes(sale.sipId)) continue;
    const score = (r.sipIds.length ? 4 : 0) + (r.client.trim() ? 2 : 0) + (r.role !== 'all' ? 1 : 0);
    if (score > bestScore) {
      best = r;
      bestScore = score;
    }
  }
  return best;
}

const daysApart = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/**
 * Whether a sale counts for incentive, knowing the cancellations up to `asOf`.
 * A cancellation in a later month than the sale only takes the sale out when
 * its rule takes back cancelled sales.
 */
export function counted(sale: RewardSale, rule: RewardRule | null, asOf: string): boolean {
  if (!rule || !sale.cancelledOn || sale.cancelledOn > asOf) return true;
  if (rule.daysLimit != null && daysApart(sale.saleDate, sale.cancelledOn) > rule.daysLimit) return true;
  if (monthOf(sale.cancelledOn) > monthOf(sale.saleDate) && !rule.deductCancelled) return true;
  return false;
}

/** The amount of the highest tier reached, 0 below the first. */
export function tierAmount(tiers: RewardTier[], value: number): number {
  let hit: RewardTier | null = null;
  for (const t of tiers) if (value >= t.from && (!hit || t.from > hit.from)) hit = t;
  return hit?.amount ?? 0;
}

/** The amount for a discount: the lowest tier it fits under, 0 above the last. */
export function discountAmount(tiers: DiscountTier[], discount: number): number {
  let hit: DiscountTier | null = null;
  for (const t of tiers) if (discount <= t.upTo && (!hit || t.upTo < hit.upTo)) hit = t;
  return hit?.amount ?? 0;
}

function countsOf(sales: RewardSale[]): RoleCounts {
  const perDay: Record<SaleRole, Map<string, number>> = { closer: new Map(), fronter: new Map() };
  for (const s of sales) perDay[s.role].set(s.saleDate, (perDay[s.role].get(s.saleDate) ?? 0) + 1);
  const days = { closer: [...perDay.closer.values()], fronter: [...perDay.fronter.values()] };
  return { closer: days.closer.reduce((n, d) => n + d, 0), fronter: days.fronter.reduce((n, d) => n + d, 0), days };
}

const prevMonth = (month: string) => {
  const [y, m] = month.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};

/** This month's sales that count for the normal incentive. */
export function countedSales(month: string, sales: RewardSale[], rules: RewardRule[]): RoleCounts {
  const { start, end } = monthBounds(month);
  return countsOf(sales.filter((s) => s.saleDate >= start && s.saleDate <= end && counted(s, ruleFor(s, rules), end)));
}

/**
 * One person's rewards for the payroll of `month`. `sales` are the person's
 * confirmed sales up to the end of that month (the earlier months as far back
 * as cancellations and first payments should still be looked at).
 */
export function computeRewards(month: string, sales: RewardSale[], plan: IncentiveSettings, settings: RewardSettings): PersonRewards {
  const { start, end } = monthBounds(month);
  const prev = monthBounds(prevMonth(month));
  const dayBefore = prev.end;
  const rules = settings.rules ?? [];
  const withRule = sales.filter((s) => s.saleDate <= end).map((s) => ({ s, rule: ruleFor(s, rules) }));

  const inMonth = withRule.filter((x) => x.s.saleDate >= start);
  const counts = countsOf(inMonth.filter((x) => counted(x.s, x.rule, end)).map((x) => x.s));
  const normal: Record<SaleRole, number> = {
    closer: computeIncentive(counts.closer, plan.closer, counts.days?.closer).amount,
    fronter: computeIncentive(counts.fronter, plan.fronter, counts.days?.fronter).amount,
  };

  const details: RewardDetail[] = [];
  const add = (kind: RewardKind, rule: RewardRule, role: SaleRole, basis: string, amount: number) => {
    if (amount > 0) details.push({ kind, rule: rule.name, role, basis, amount });
  };
  const s = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

  for (const rule of rules) {
    if (!rule.enabled) continue;
    for (const role of SALE_ROLES) {
      const mine = withRule.filter((x) => x.rule === rule && x.s.role === role).map((x) => x.s);
      if (mine.length === 0) continue;
      const cur = mine.filter((x) => x.saleDate >= start);
      const curCounted = cur.filter((x) => counted(x, rule, end));
      const last = mine.filter((x) => x.saleDate >= prev.start && x.saleDate <= prev.end && counted(x, rule, end));

      if (rule.rewardPct > 0 && curCounted.length > 0 && counts[role] > 0) {
        const share = Math.round((normal[role] * curCounted.length) / counts[role]);
        add('percent', rule, role, `${rule.rewardPct}% of PKR ${share} incentive on ${s(curCounted.length, 'sale')}`, Math.round((share * rule.rewardPct) / 100));
      }
      if (cur.length > 0) add('gross', rule, role, `${s(cur.length, 'sale')} made`, tierAmount(rule.grossTiers, cur.length));

      const forDiscount = (rule.discountOn === 'current' ? curCounted : last).filter((x) => x.discount != null);
      const won = forDiscount.filter((x) => discountAmount(rule.discountTiers, x.discount!) > 0);
      add(
        'discount',
        rule,
        role,
        `${s(won.length, 'sale')} of ${rule.discountOn === 'current' ? 'this' : 'last'} month within the discount limit`,
        won.reduce((n, x) => n + discountAmount(rule.discountTiers, x.discount!), 0),
      );

      const paid = mine.filter(
        (x) => x.firstPaymentOn && x.firstPaymentOn >= start && x.firstPaymentOn <= end && x.downPayment != null && (x.value ?? 0) > 0 && counted(x, rule, end),
      );
      const paidWon = paid.filter((x) => tierAmount(rule.dpPctTiers, (x.downPayment! / x.value!) * 100) > 0);
      add(
        'dpPercent',
        rule,
        role,
        `${s(paidWon.length, 'sale')} with the first monthly payment received`,
        paidWon.reduce((n, x) => n + tierAmount(rule.dpPctTiers, (x.downPayment! / x.value!) * 100), 0),
      );

      const dpTotal = last.reduce((n, x) => n + (x.downPayment ?? 0), 0);
      if (dpTotal > 0) add('dpTarget', rule, role, `down payments of ${Math.round(dpTotal)} on last month's sales`, tierAmount(rule.dpTargetTiers, dpTotal));
    }
  }

  // earlier sales cancelled this month: what their month earned with them, less what it earns without
  let deduction = 0;
  const lostMonths = new Set(
    withRule
      .filter((x) => x.s.saleDate < start && x.s.cancelledOn && x.s.cancelledOn >= start && x.s.cancelledOn <= end && !counted(x.s, x.rule, end))
      .map((x) => monthOf(x.s.saleDate)),
  );
  for (const m of [...lostMonths].sort()) {
    const b = monthBounds(m);
    const of = withRule.filter((x) => x.s.saleDate >= b.start && x.s.saleDate <= b.end);
    const before = countsOf(of.filter((x) => counted(x.s, x.rule, dayBefore)).map((x) => x.s));
    const after = countsOf(of.filter((x) => counted(x.s, x.rule, end)).map((x) => x.s));
    for (const role of SALE_ROLES) {
      const lost = computeIncentive(before[role], plan[role], before.days?.[role]).amount - computeIncentive(after[role], plan[role], after.days?.[role]).amount;
      if (lost <= 0) continue;
      deduction += lost;
      details.push({ kind: 'cancelled', rule: '', role, basis: `${s(before[role] - after[role], 'sale')} of ${m} cancelled`, amount: lost });
    }
  }

  const byComponent = new Map<string, number>();
  for (const d of details) {
    if (d.kind === 'cancelled') continue;
    byComponent.set(REWARD_COMPONENT[d.kind], (byComponent.get(REWARD_COMPONENT[d.kind]) ?? 0) + d.amount);
  }
  return { counts, additions: [...byComponent].map(([component, amount]) => ({ component, amount })), deduction, details };
}
