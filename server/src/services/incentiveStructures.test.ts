import { describe, expect, it } from 'vitest';
import { computeRewards } from './clientRewards.js';
import { planFor, structureOf } from './incentives.js';
import { incentiveOf } from './sales.js';
import type { IncentiveSettings } from './settings.js';

const settings: IncentiveSettings = {
  closer: { mode: 'reached', slabs: [{ from: 1, rate: 300 }] },
  fronter: { mode: 'reached', slabs: [{ from: 1, rate: 100 }] },
  structures: [
    { id: 'a', name: 'Senior closers', role: 'closer', mode: 'reached', slabs: [{ from: 1, rate: 1000 }], sipIds: ['2026-0001'] },
    { id: 'b', name: 'New fronters', role: 'fronter', mode: 'stepped', slabs: [{ from: 3, rate: 50 }], sipIds: ['2026-0001', '2026-0002'] },
  ],
  includeInPayroll: true,
};

describe('slab structures', () => {
  it('pays a person by the structure they are on, per role', () => {
    expect(incentiveOf({ closer: 4, fronter: 4 }, planFor(settings, '2026-0001'))).toMatchObject({ closer: { amount: 4000 }, fronter: { amount: 100 }, total: 4100 });
    // on a fronter structure only: closer sales follow the role's own slabs
    expect(incentiveOf({ closer: 4, fronter: 4 }, planFor(settings, '2026-0002')).total).toBe(1200 + 100);
  });

  it('leaves everyone else on the role slabs', () => {
    expect(planFor(settings, '2026-0009')).toBe(settings);
    expect(structureOf(settings, '2026-0009', 'closer')).toBeNull();
    expect(structureOf(settings, '2026-0002', 'fronter')?.name).toBe('New fronters');
    expect(incentiveOf({ closer: 4, fronter: 4 }, planFor(settings, '2026-0009')).total).toBe(1200 + 400);
  });

  it('works with settings saved before structures existed', () => {
    const old: IncentiveSettings = { closer: settings.closer, fronter: settings.fronter, includeInPayroll: true };
    expect(planFor(old, '2026-0001')).toBe(old);
  });

  it('feeds the percent reward of a rule from the structure incentive', () => {
    const sale = { id: 1, sipId: '2026-0001', role: 'closer' as const, saleDate: '2026-12-05', client: 'Acme', value: null, discount: null, downPayment: null, cancelledOn: null, firstPaymentOn: null };
    const rule = { id: 'r', name: 'Acme', enabled: true, client: 'Acme', role: 'all' as const, sipIds: [], daysLimit: null, rewardPct: 10, grossTiers: [], discountTiers: [], discountOn: 'last' as const, dpPctTiers: [], dpTargetTiers: [], deductCancelled: true };
    const r = computeRewards('2026-12', [sale], planFor(settings, '2026-0001'), { rules: [rule] });
    expect(r.additions).toEqual([{ component: 'Client reward', amount: 100 }]);
  });
});
