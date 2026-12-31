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
 *     daily      an amount for each day by the sales made that day
 *     discountCount  an amount once, for enough sales within a discount limit
 *     dpCount    an amount once, for enough sales whose down payment
 *                reached an amount (a sale charged 150 or more counts)
 *
 *   earlier sales
 *     discount   the same, on last month's sales (when the rule says so)
 *     dpPercent  an amount per sale by its down payment as a % of the sale
 *                value, in the month the first monthly payment is received
 *     dpTarget   an amount by the total down payment of last month's sales
 *     firstPayment  a % of the incentive a sale earned, paid again in the
 *                month its first monthly payment is received
 *     cancelled  a sale of an earlier month cancelled in M within the rule's
 *                days limit: the incentive it earned is taken back
 *
 * Awards are prizes HR gave a person by hand for the month. One is paid when
 * the person's counted sales of the month reach the award's bench, if it has one.
 *
 * A sale cancelled within the days limit in its own month does not count for
 * that month. A sale cancelled after the limit keeps what it earned.
 *
 * The person's slab structure can set its own days for cancelled sales
 * (`cancelPaidDays`): a sale cancelled more than that many days after the
 * sale still counts and is paid, one cancelled within those days earns
 * nothing, and what it earned in an earlier month is taken back. Where the
 * structure says so, it decides for every sale of that role, whatever the
 * sale's rule says.
 *
 * A cancelled sale that neither a structure nor a rule speaks for earns
 * nothing, and what it earned in an earlier month is taken back.
 */
import { monthBounds, monthOf } from '../lib/dates.js';
import { computeIncentive, SALE_ROLES, type SaleRole } from './incentives.js';
import type { DiscountCountTier, DiscountTier, DpCountTier, IncentiveSettings, RewardRule, RewardSettings, RewardTier } from './settings.js';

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

export type RewardKind = 'percent' | 'gross' | 'discount' | 'discountCount' | 'dpCount' | 'daily' | 'firstPayment' | 'dpPercent' | 'dpTarget' | 'award' | 'management' | 'cancelled';

/** A prize given to a person for a month, as payroll sees it. */
export interface GivenAward {
  name: string;
  place: number;
  amount: number;
  /** counted sales the person needs in the month to be paid; null = none */
  minSales: number | null;
  note: string | null;
}

export interface RewardDetail {
  kind: RewardKind;
  /** the rule's or the award's name; empty for cancelled sales */
  rule: string;
  /** absent for an award, which is not for one role */
  role?: SaleRole;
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
  discountCount: 'Discount reward',
  dpCount: 'Down payment reward',
  daily: 'Daily sales perk',
  firstPayment: 'First payment perk',
  award: 'Perk award',
  dpPercent: 'Down payment reward',
  dpTarget: 'Down payment reward',
  management: 'Management perk',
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
export function counted(sale: RewardSale, rule: RewardRule | null, asOf: string, plan?: Pick<IncentiveSettings, SaleRole> | null): boolean {
  if (!sale.cancelledOn || sale.cancelledOn > asOf) return true;
  const paidDays = plan?.[sale.role]?.cancelPaidDays;
  if (paidDays != null) return daysApart(sale.saleDate, sale.cancelledOn) > paidDays;
  // neither the structure nor a rule speaks for it: a cancelled sale earns nothing
  if (!rule) return false;
  if (rule.daysLimit != null && daysApart(sale.saleDate, sale.cancelledOn) > rule.daysLimit) return true;
  if (monthOf(sale.cancelledOn) > monthOf(sale.saleDate) && !rule.deductCancelled) return true;
  return false;
}

/**
 * What the payroll of `month` does with a sale:
 *
 *   paid           it counts and earns
 *   paidCancelled  cancelled, and still counts (cancelled after the days limit)
 *   notPaid        cancelled and earns nothing
 *   takenBack      a sale of an earlier month cancelled in this one: what it
 *                  earned is deducted on this month's payslip
 */
export type SaleState = 'paid' | 'paidCancelled' | 'notPaid' | 'takenBack';

export function saleState(sale: RewardSale, rule: RewardRule | null, month: string, plan?: Pick<IncentiveSettings, SaleRole> | null): SaleState {
  const { start, end } = monthBounds(month);
  if (counted(sale, rule, end, plan)) return sale.cancelledOn && sale.cancelledOn <= end ? 'paidCancelled' : 'paid';
  return sale.saleDate < start && sale.cancelledOn! >= start ? 'takenBack' : 'notPaid';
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

/** The most a discount-count step pays for these sales: a step is met when enough sales are within its discount limit. */
export function discountCountAmount(tiers: DiscountCountTier[], discounts: number[]): number {
  let best = 0;
  for (const t of tiers) if (t.sales >= 1 && discounts.filter((d) => d <= t.upTo).length >= t.sales) best = Math.max(best, t.amount);
  return best;
}

/** The step that pays most among those met: a step is met when enough sales have a down payment of its amount or more. */
export function dpCountStep(tiers: DpCountTier[], downPayments: number[]): DpCountTier | null {
  let best: DpCountTier | null = null;
  for (const t of tiers) if (t.sales >= 1 && downPayments.filter((d) => d >= t.from).length >= t.sales && (!best || t.amount > best.amount)) best = t;
  return best;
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
export function countedSales(month: string, sales: RewardSale[], rules: RewardRule[], plan?: Pick<IncentiveSettings, SaleRole> | null): RoleCounts {
  const { start, end } = monthBounds(month);
  return countsOf(sales.filter((s) => s.saleDate >= start && s.saleDate <= end && counted(s, ruleFor(s, rules), end, plan)));
}

/**
 * One person's rewards for the payroll of `month`. `sales` are the person's
 * confirmed sales up to the end of that month (the earlier months as far back
 * as cancellations and first payments should still be looked at).
 */
export function computeRewards(month: string, sales: RewardSale[], plan: IncentiveSettings, settings: RewardSettings, awards: GivenAward[] = []): PersonRewards {
  const { start, end } = monthBounds(month);
  const prev = monthBounds(prevMonth(month));
  const dayBefore = prev.end;
  const rules = settings.rules ?? [];
  const withRule = sales.filter((s) => s.saleDate <= end).map((s) => ({ s, rule: ruleFor(s, rules) }));

  const inMonth = withRule.filter((x) => x.s.saleDate >= start);
  const counts = countsOf(inMonth.filter((x) => counted(x.s, x.rule, end, plan)).map((x) => x.s));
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
      const curCounted = cur.filter((x) => counted(x, rule, end, plan));
      const last = mine.filter((x) => x.saleDate >= prev.start && x.saleDate <= prev.end && counted(x, rule, end, plan));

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

      const within = forDiscount.map((x) => x.discount!);
      const countPay = discountCountAmount(rule.discountCountTiers ?? [], within);
      if (countPay > 0) {
        const met = (rule.discountCountTiers ?? []).filter((t) => t.amount === countPay && within.filter((d) => d <= t.upTo).length >= t.sales)[0];
        add('discountCount', rule, role, `${s(within.filter((d) => d <= met.upTo).length, 'sale')} of ${rule.discountOn === 'current' ? 'this' : 'last'} month with a discount of ${met.upTo} or less (needs ${met.sales})`, countPay);
      }

      const dps = curCounted.filter((x) => x.downPayment != null).map((x) => x.downPayment!);
      const dpStep = dpCountStep(rule.dpCountTiers ?? [], dps);
      if (dpStep) add('dpCount', rule, role, `${s(dps.filter((d) => d >= dpStep.from).length, 'sale')} with a down payment of ${dpStep.from} or more (needs ${dpStep.sales})`, dpStep.amount);

      if (rule.dailyTiers?.length) {
        const perDay = new Map<string, number>();
        for (const x of curCounted) perDay.set(x.saleDate, (perDay.get(x.saleDate) ?? 0) + 1);
        const won = [...perDay.values()].filter((n) => tierAmount(rule.dailyTiers!, n) > 0);
        add('daily', rule, role, `${s(won.length, 'day')} that reached the daily sales step`, won.reduce((n, d) => n + tierAmount(rule.dailyTiers!, d), 0));
      }

      if ((rule.firstPaymentPct ?? 0) > 0) {
        // each sale's share of the incentive its own month earned for the role
        const shareOf = new Map<string, number>();
        const share = (m: string) => {
          if (!shareOf.has(m)) {
            const b = monthBounds(m);
            const c = countsOf(withRule.filter((x) => x.s.saleDate >= b.start && x.s.saleDate <= b.end && counted(x.s, x.rule, end, plan)).map((x) => x.s));
            shareOf.set(m, c[role] > 0 ? computeIncentive(c[role], plan[role], c.days?.[role]).amount / c[role] : 0);
          }
          return shareOf.get(m)!;
        };
        const got = mine.filter((x) => x.firstPaymentOn && x.firstPaymentOn >= start && x.firstPaymentOn <= end && counted(x, rule, end, plan));
        const base = got.reduce((n, x) => n + share(monthOf(x.saleDate)), 0);
        if (got.length) add('firstPayment', rule, role, `${rule.firstPaymentPct}% of PKR ${Math.round(base)} incentive on ${s(got.length, 'sale')} with the first monthly payment received`, Math.round((base * rule.firstPaymentPct!) / 100));
      }

      const paid = mine.filter(
        (x) => x.firstPaymentOn && x.firstPaymentOn >= start && x.firstPaymentOn <= end && x.downPayment != null && (x.value ?? 0) > 0 && counted(x, rule, end, plan),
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

  // prizes given by hand; one with a bench is paid only when the month's counted sales reach it
  const sold = counts.closer + counts.fronter;
  for (const a of awards) {
    if (a.amount <= 0 || (a.minSales != null && sold < a.minSales)) continue;
    const place = a.place === 1 ? '1st' : a.place === 2 ? '2nd' : a.place === 3 ? '3rd' : `${a.place}th`;
    details.push({ kind: 'award', rule: a.name, basis: `${place} place${a.note ? `, ${a.note}` : ''}`, amount: a.amount });
  }

  // earlier sales cancelled this month: what their month earned with them, less what it earns without
  let deduction = 0;
  const lostMonths = new Set(
    withRule
      .filter((x) => x.s.saleDate < start && x.s.cancelledOn && x.s.cancelledOn >= start && x.s.cancelledOn <= end && !counted(x.s, x.rule, end, plan))
      .map((x) => monthOf(x.s.saleDate)),
  );
  for (const m of [...lostMonths].sort()) {
    const b = monthBounds(m);
    const of = withRule.filter((x) => x.s.saleDate >= b.start && x.s.saleDate <= b.end);
    const before = countsOf(of.filter((x) => counted(x.s, x.rule, dayBefore, plan)).map((x) => x.s));
    const after = countsOf(of.filter((x) => counted(x.s, x.rule, end, plan)).map((x) => x.s));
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
