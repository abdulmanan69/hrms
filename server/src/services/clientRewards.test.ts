import { describe, expect, it } from 'vitest';
import { computeRewards, counted, countedSales, discountAmount, ruleFor, saleState, tierAmount, type RewardSale } from './clientRewards.js';
import type { IncentiveSettings, RewardRule } from './settings.js';

const plan: IncentiveSettings = {
  closer: { mode: 'reached', slabs: [{ from: 1, rate: 1000 }] },
  fronter: { mode: 'reached', slabs: [{ from: 1, rate: 200 }] },
  includeInPayroll: true,
};

const rule = (over: Partial<RewardRule> = {}): RewardRule => ({
  id: 'r1',
  name: 'Acme',
  enabled: true,
  client: 'Acme',
  role: 'all',
  sipIds: [],
  daysLimit: 30,
  rewardPct: 0,
  grossTiers: [],
  discountTiers: [],
  discountOn: 'last',
  dpPctTiers: [],
  dpTargetTiers: [],
  deductCancelled: true,
  ...over,
});

let nextId = 1;
const sale = (saleDate: string, over: Partial<RewardSale> = {}): RewardSale => ({
  id: nextId++,
  sipId: 'W1',
  role: 'closer',
  saleDate,
  client: 'Acme',
  value: 1000,
  discount: null,
  downPayment: null,
  cancelledOn: null,
  firstPaymentOn: null,
  ...over,
});

describe('which rule a sale follows', () => {
  it('prefers named people, then one client, then one role', () => {
    const all = rule({ id: 'all', client: '' });
    const client = rule({ id: 'client' });
    const person = rule({ id: 'person', client: '', sipIds: ['W1'] });
    expect(ruleFor(sale('2026-11-03'), [all, client])?.id).toBe('client');
    expect(ruleFor(sale('2026-11-03'), [all, client, person])?.id).toBe('person');
    expect(ruleFor(sale('2026-11-03', { client: 'Other' }), [client])).toBeNull();
    expect(ruleFor(sale('2026-11-03', { client: ' acme ' }), [client])?.id).toBe('client');
    expect(ruleFor(sale('2026-11-03'), [rule({ enabled: false })])).toBeNull();
  });
});

describe('tiers', () => {
  it('pays the highest step reached', () => {
    const t = [{ from: 5, amount: 1000 }, { from: 10, amount: 3000 }];
    expect(tierAmount(t, 4)).toBe(0);
    expect(tierAmount(t, 5)).toBe(1000);
    expect(tierAmount(t, 12)).toBe(3000);
  });
  it('pays the lowest discount step the discount fits under', () => {
    const t = [{ upTo: 0, amount: 500 }, { upTo: 10, amount: 200 }];
    expect(discountAmount(t, 0)).toBe(500);
    expect(discountAmount(t, 7)).toBe(200);
    expect(discountAmount(t, 11)).toBe(0);
  });
});

describe('cancelled sales', () => {
  it('a cancelled sale that no structure and no rule speaks for earns nothing', () => {
    expect(counted(sale('2026-11-03', { cancelledOn: '2026-11-05' }), null, '2026-11-30')).toBe(false);
    expect(counted(sale('2026-11-03', { cancelledOn: '2026-11-05' }), null, '2026-11-30', plan)).toBe(false);
    // not cancelled yet on the day asked about
    expect(counted(sale('2026-11-03', { cancelledOn: '2026-12-05' }), null, '2026-11-30')).toBe(true);
    expect(counted(sale('2026-11-03'), null, '2026-11-30')).toBe(true);
  });
  it('does not count when cancelled within the days limit, counts after it', () => {
    const r = rule({ daysLimit: 10 });
    expect(counted(sale('2026-11-03', { cancelledOn: '2026-11-13' }), r, '2026-11-30')).toBe(false);
    expect(counted(sale('2026-11-03', { cancelledOn: '2026-11-14' }), r, '2026-11-30')).toBe(true);
    expect(counted(sale('2026-11-03', { cancelledOn: '2026-11-20' }), rule({ daysLimit: null }), '2026-11-30')).toBe(false);
  });
  it('leaves the month it was sold in alone when cancelled later, and takes the incentive back that month', () => {
    const rules = [rule()];
    const sales = [sale('2026-11-03'), sale('2026-11-20', { cancelledOn: '2026-12-05' })];
    expect(countedSales('2026-11', sales, rules).closer).toBe(2);
    const dec = computeRewards('2026-12', sales, plan, { rules });
    expect(dec.deduction).toBe(1000);
    expect(dec.details.find((d) => d.kind === 'cancelled')?.basis).toBe('1 sale of 2026-11 cancelled');
    // only in the month of the cancellation
    expect(computeRewards('2027-01', sales, plan, { rules }).deduction).toBe(0);
  });
  it('a structure that pays cancelled sales counts one cancelled after its N days, and nothing sooner', () => {
    const paid: IncentiveSettings = { ...plan, closer: { ...plan.closer, cancelPaidDays: 7 } };
    // within 7 days: earns nothing
    expect(counted(sale('2026-11-03', { cancelledOn: '2026-11-04' }), null, '2026-11-30', paid)).toBe(false);
    expect(counted(sale('2026-11-03', { cancelledOn: '2026-11-10' }), null, '2026-11-30', paid)).toBe(false);
    // on the 8th day: paid like any other sale, with or without a rule that says otherwise
    expect(counted(sale('2026-11-03', { cancelledOn: '2026-11-11' }), null, '2026-11-30', paid)).toBe(true);
    expect(counted(sale('2026-11-03', { cancelledOn: '2026-11-11' }), rule({ daysLimit: 30 }), '2026-11-30', paid)).toBe(true);
    // not cancelled yet on the day asked about
    expect(counted(sale('2026-11-03', { cancelledOn: '2026-12-11' }), null, '2026-11-30', paid)).toBe(true);
    // the other role has no such setting: a cancelled sale earns nothing there
    expect(counted(sale('2026-11-03', { role: 'fronter', cancelledOn: '2026-11-25' }), null, '2026-11-30', paid)).toBe(false);
    // 0 days: only a sale cancelled the day it was made earns nothing
    const zero: IncentiveSettings = { ...plan, closer: { ...plan.closer, cancelPaidDays: 0 } };
    expect(counted(sale('2026-11-03', { cancelledOn: '2026-11-03' }), null, '2026-11-30', zero)).toBe(false);
    expect(counted(sale('2026-11-03', { cancelledOn: '2026-11-04' }), null, '2026-11-30', zero)).toBe(true);

    const sales = [sale('2026-11-03'), sale('2026-11-05', { cancelledOn: '2026-11-09' }), sale('2026-11-06', { cancelledOn: '2026-11-20' })];
    expect(countedSales('2026-11', sales, [], paid).closer).toBe(2);
    expect(countedSales('2026-11', sales, []).closer).toBe(1);
    expect(computeRewards('2026-11', sales, paid, { rules: [] }).counts.closer).toBe(2);
  });
  it('a structure that pays cancelled sales takes back a sale cancelled within its N days, in the month it is cancelled', () => {
    const paid: IncentiveSettings = { ...plan, closer: { ...plan.closer, cancelPaidDays: 7 } };
    // the sale of the 20th is cancelled 15 days later and keeps what it earned; the one of the 28th, 4 days later, does not
    const sales = [sale('2026-11-03'), sale('2026-11-20', { cancelledOn: '2026-12-05' }), sale('2026-11-28', { cancelledOn: '2026-12-02' })];
    expect(countedSales('2026-11', sales, [], paid).closer).toBe(3);
    const dec = computeRewards('2026-12', sales, paid, { rules: [] });
    expect(dec.deduction).toBe(1000);
    expect(dec.details.find((d) => d.kind === 'cancelled')?.basis).toBe('1 sale of 2026-11 cancelled');
    expect(computeRewards('2027-01', sales, paid, { rules: [] }).deduction).toBe(0);
  });
  it('takes nothing back when the rule does not, or when the limit has passed', () => {
    const sales = [sale('2026-11-03', { cancelledOn: '2026-12-20' })];
    expect(computeRewards('2026-12', sales, plan, { rules: [rule({ deductCancelled: false })] }).deduction).toBe(0);
    expect(computeRewards('2026-12', sales, plan, { rules: [rule({ daysLimit: 30 })] }).deduction).toBe(0);
    expect(computeRewards('2026-12', sales, plan, { rules: [rule({ daysLimit: 60 })] }).deduction).toBe(1000);
  });
  it('takes back by the slab the month falls to', () => {
    const slabs: IncentiveSettings = { ...plan, closer: { mode: 'reached', slabs: [{ from: 1, rate: 300 }, { from: 3, rate: 500 }] } };
    const sales = [sale('2026-11-03'), sale('2026-11-04'), sale('2026-11-20', { cancelledOn: '2026-12-05' })];
    // 3 × 500 = 1,500 was earned; 2 × 300 = 600 is right
    expect(computeRewards('2026-12', sales, slabs, { rules: [rule()] }).deduction).toBe(900);
  });
});

describe('this month rewards', () => {
  it('pays a percent of the incentive for the share of the client, and a reward by sales made', () => {
    const rules = [rule({ rewardPct: 10, grossTiers: [{ from: 3, amount: 5000 }] })];
    const sales = [
      sale('2026-11-03'),
      sale('2026-11-04'),
      sale('2026-11-05', { cancelledOn: '2026-11-10' }),
      sale('2026-11-06', { client: 'Other' }),
    ];
    const r = computeRewards('2026-11', sales, plan, { rules });
    expect(r.counts.closer).toBe(3);
    // 3 counted sales earn 3,000; 2 are Acme's: 10% of 2,000
    expect(r.additions).toEqual([
      { component: 'Client reward', amount: 200 },
      { component: 'Gross sales reward', amount: 5000 },
    ]);
  });
  it('pays the discount reward on this month or on last month', () => {
    const tiers = [{ upTo: 0, amount: 500 }, { upTo: 10, amount: 200 }];
    const sales = [sale('2026-11-03', { discount: 0 }), sale('2026-11-04', { discount: 8 }), sale('2026-11-05', { discount: 25 }), sale('2026-11-06')];
    const now = computeRewards('2026-11', sales, plan, { rules: [rule({ discountTiers: tiers, discountOn: 'current' })] });
    expect(now.additions).toEqual([{ component: 'Discount reward', amount: 700 }]);
    const later = [rule({ discountTiers: tiers, discountOn: 'last' })];
    expect(computeRewards('2026-11', sales, plan, { rules: later }).additions).toEqual([]);
    expect(computeRewards('2026-12', sales, plan, { rules: later }).additions).toEqual([{ component: 'Discount reward', amount: 700 }]);
  });
});

describe('down payment rewards', () => {
  it('pays by the down payment percent in the month the first payment is received', () => {
    const rules = [rule({ dpPctTiers: [{ from: 20, amount: 1000 }, { from: 50, amount: 2500 }] })];
    const sales = [
      sale('2026-10-10', { downPayment: 300, firstPaymentOn: '2026-12-02' }),
      sale('2026-11-10', { downPayment: 600, firstPaymentOn: '2026-12-09' }),
      sale('2026-11-11', { downPayment: 100, firstPaymentOn: '2026-12-09' }),
      sale('2026-11-12', { downPayment: 900 }),
    ];
    expect(computeRewards('2026-12', sales, plan, { rules }).additions).toEqual([{ component: 'Down payment reward', amount: 3500 }]);
    expect(computeRewards('2026-11', sales, plan, { rules }).additions).toEqual([]);
  });
  it('pays by the total down payment of last month', () => {
    const rules = [rule({ dpTargetTiers: [{ from: 1000, amount: 4000 }] })];
    const sales = [sale('2026-11-10', { downPayment: 600 }), sale('2026-11-11', { downPayment: 500 }), sale('2026-12-01', { downPayment: 5000 })];
    expect(computeRewards('2026-12', sales, plan, { rules }).additions).toEqual([{ component: 'Down payment reward', amount: 4000 }]);
    expect(computeRewards('2026-11', sales, plan, { rules }).additions).toEqual([]);
  });
});

describe('who a rule is for', () => {
  it('pays only the named people and role', () => {
    const rules = [rule({ sipIds: ['W2'], role: 'closer', grossTiers: [{ from: 1, amount: 900 }] })];
    expect(computeRewards('2026-11', [sale('2026-11-03')], plan, { rules }).additions).toEqual([]);
    expect(computeRewards('2026-11', [sale('2026-11-03', { sipId: 'W2' })], plan, { rules }).additions).toEqual([{ component: 'Gross sales reward', amount: 900 }]);
    expect(computeRewards('2026-11', [sale('2026-11-03', { sipId: 'W2', role: 'fronter' })], plan, { rules }).additions).toEqual([]);
  });
  it('with no rules, a cancelled sale earns nothing and an earlier month gives its incentive back', () => {
    const r = computeRewards('2026-12', [sale('2026-12-02'), sale('2026-12-03', { cancelledOn: '2026-12-04' }), sale('2026-11-03', { cancelledOn: '2026-12-04' })], plan, { rules: [] });
    expect(r.counts.closer).toBe(1);
    expect(r.additions).toEqual([]);
    expect(r.deduction).toBe(1000);
    expect(r.details).toEqual([{ kind: 'cancelled', rule: '', role: 'closer', basis: '1 sale of 2026-11 cancelled', amount: 1000 }]);
  });
});

describe('more perks', () => {
  const base = { id: 'p', name: 'Perk', enabled: true, client: '', role: 'all' as const, sipIds: [], daysLimit: null, rewardPct: 0, grossTiers: [], discountTiers: [], discountOn: 'current' as const, dpPctTiers: [], dpTargetTiers: [], deductCancelled: true };
  const flat = { closer: { mode: 'reached' as const, slabs: [{ from: 1, rate: 1000 }] }, fronter: { mode: 'reached' as const, slabs: [] }, includeInPayroll: true };
  let n = 100;
  const made = (saleDate: string, extra: Record<string, unknown> = {}) => ({ id: n++, sipId: 'W1', role: 'closer' as const, saleDate, client: 'Acme', value: 1000, discount: null, downPayment: null, cancelledOn: null, firstPaymentOn: null, ...extra });

  it('pays a day that reached the daily step, each such day', () => {
    const sales = [...Array.from({ length: 5 }, () => made('2026-12-03')), ...Array.from({ length: 6 }, () => made('2026-12-04')), ...Array.from({ length: 4 }, () => made('2026-12-05'))];
    const r = computeRewards('2026-12', sales, flat, { rules: [{ ...base, dailyTiers: [{ from: 5, amount: 10000 }] }] });
    expect(r.additions).toEqual([{ component: 'Daily sales perk', amount: 20000 }]);
  });

  it('pays once for enough sales within a discount limit', () => {
    const rules = [{ ...base, discountCountTiers: [{ sales: 3, upTo: 50, amount: 4000 }, { sales: 5, upTo: 50, amount: 9000 }] }];
    const three = [made('2026-12-03', { discount: 10 }), made('2026-12-04', { discount: 50 }), made('2026-12-05', { discount: 0 }), made('2026-12-06', { discount: 80 }), made('2026-12-07')];
    expect(computeRewards('2026-12', three, flat, { rules }).additions).toEqual([{ component: 'Discount reward', amount: 4000 }]);
    expect(computeRewards('2026-12', three.slice(0, 2), flat, { rules }).additions).toEqual([]);
    const five = [...three, made('2026-12-08', { discount: 20 }), made('2026-12-09', { discount: 30 })];
    expect(computeRewards('2026-12', five, flat, { rules }).additions).toEqual([{ component: 'Discount reward', amount: 9000 }]);
  });

  it('pays a share of the incentive again when the first monthly payment comes', () => {
    const sales = [made('2026-11-03', { firstPaymentOn: '2026-12-10' }), made('2026-11-04')];
    const rules = [{ ...base, firstPaymentPct: 20 }];
    expect(computeRewards('2026-12', sales, flat, { rules }).additions).toEqual([{ component: 'First payment perk', amount: 200 }]);
    expect(computeRewards('2026-11', sales, flat, { rules }).additions).toEqual([]);
  });

  it('pays an award given by hand, unless the bench is not reached', () => {
    const sales = Array.from({ length: 25 }, (_, i) => made(`2026-12-${String((i % 20) + 1).padStart(2, '0')}`));
    const award = { name: 'Top QA', place: 2, amount: 15000, minSales: 25, note: null };
    const r = computeRewards('2026-12', sales, flat, { rules: [] }, [award, { name: 'Best call', place: 1, amount: 5000, minSales: null, note: 'week 2' }]);
    expect(r.additions).toEqual([{ component: 'Perk award', amount: 20000 }]);
    expect(r.details.map((d) => d.basis)).toEqual(['2nd place', '1st place, week 2']);
    expect(computeRewards('2026-12', sales.slice(0, 24), flat, { rules: [] }, [award]).additions).toEqual([]);
    expect(computeRewards('2026-12', [], flat, { rules: [] }, [{ ...award, minSales: null }]).additions).toEqual([{ component: 'Perk award', amount: 15000 }]);
  });
});

describe('down payment by number of sales', () => {
  const base = { id: 'p', name: 'Perk', enabled: true, client: '', role: 'all' as const, sipIds: [], daysLimit: null, rewardPct: 0, grossTiers: [], discountTiers: [], discountOn: 'current' as const, dpPctTiers: [], dpTargetTiers: [], deductCancelled: true };
  const flat = { closer: { mode: 'reached' as const, slabs: [] }, fronter: { mode: 'reached' as const, slabs: [] }, includeInPayroll: true };
  const made = (id: number, downPayment: number | null) => ({ id, sipId: 'W1', role: 'closer' as const, saleDate: '2026-12-03', client: 'Acme', value: null, discount: null, downPayment, cancelledOn: null, firstPaymentOn: null });

  it('counts a sale charged the amount or more, and pays the best step met', () => {
    const rules = [{ ...base, dpCountTiers: [{ sales: 2, from: 150, amount: 3000 }, { sales: 4, from: 150, amount: 8000 }] }];
    const sales = [made(1, 150), made(2, 200), made(3, 149), made(4, null)];
    expect(computeRewards('2026-12', sales, flat, { rules }).additions).toEqual([{ component: 'Down payment reward', amount: 3000 }]);
    expect(computeRewards('2026-12', sales.slice(0, 1), flat, { rules }).additions).toEqual([]);
    expect(computeRewards('2026-12', [...sales, made(5, 300), made(6, 150)], flat, { rules }).additions).toEqual([{ component: 'Down payment reward', amount: 8000 }]);
  });
});

describe('what payroll does with a sale', () => {
  const days7 = { ...plan, closer: { ...plan.closer, cancelPaidDays: 7 } };
  it('pays a sale that is not cancelled, or is cancelled after the month', () => {
    expect(saleState(sale('2026-12-03'), null, '2026-12', days7)).toBe('paid');
    expect(saleState(sale('2026-12-03', { cancelledOn: '2027-01-02' }), null, '2026-12', days7)).toBe('paid');
  });
  it('keeps a sale cancelled after the days of its structure', () => {
    expect(saleState(sale('2026-12-03', { cancelledOn: '2026-12-20' }), null, '2026-12', days7)).toBe('paidCancelled');
  });
  it('does not pay a sale cancelled within the days', () => {
    expect(saleState(sale('2026-12-03', { cancelledOn: '2026-12-08' }), null, '2026-12', days7)).toBe('notPaid');
    // no structure days and no rule: a cancelled sale earns nothing
    expect(saleState(sale('2026-12-03', { cancelledOn: '2026-12-25' }), null, '2026-12', plan)).toBe('notPaid');
  });
  it('takes back a sale of an earlier month cancelled in this one', () => {
    expect(saleState(sale('2026-11-28', { cancelledOn: '2026-12-02' }), null, '2026-12', days7)).toBe('takenBack');
    // the month after, it is only a sale that was not paid
    expect(saleState(sale('2026-11-28', { cancelledOn: '2026-12-02' }), null, '2027-01', days7)).toBe('notPaid');
  });
});
