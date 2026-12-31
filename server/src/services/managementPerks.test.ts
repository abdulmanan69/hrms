import { describe, expect, it } from 'vitest';
import { managementDetails, type ActiveSales } from './managementPerks.js';
import type { ManagementPerk } from './settings.js';

const perk = (over: Partial<ManagementPerk> = {}): ManagementPerk => ({
  id: 'm1',
  name: 'Floor manager perk',
  enabled: true,
  sipIds: ['M1'],
  role: 'closer',
  of: 'everyone',
  fromSipIds: [],
  mode: 'reached',
  slabs: [{ from: 1, rate: 100 }],
  ...over,
});
const active: ActiveSales = new Map([
  ['A1', { closer: 10, fronter: 2 }],
  ['A2', { closer: 5, fronter: 0 }],
  ['A3', { closer: 0, fronter: 7 }],
]);
const teamOf = (lead: string) => (lead === 'M1' ? ['A1', 'A3'] : []);

describe('management perks', () => {
  it('pays a fixed amount for every active sale of the company', () => {
    const [d] = managementDetails([perk()], 'M1', active, teamOf);
    expect(d).toMatchObject({ kind: 'management', rule: 'Floor manager perk', amount: 1500, basis: '15 active sales of the company' });
  });
  it('counts only the team of the person paid', () => {
    const [d] = managementDetails([perk({ of: 'team' })], 'M1', active, teamOf);
    expect(d.amount).toBe(1000);
    expect(d.basis).toBe('10 active sales of the team (2 people)');
  });
  it('counts only the named people, and fronter credits when asked', () => {
    const [d] = managementDetails([perk({ of: 'people', fromSipIds: ['A2', 'A3', 'A3'], role: 'fronter' })], 'M1', active, teamOf);
    expect(d).toMatchObject({ amount: 700, basis: '7 active transfers of 2 named people' });
  });
  it('pays by slabs: nothing below the first, the rate of the slab reached above it', () => {
    const slabs = [{ from: 20, rate: 100 }, { from: 40, rate: 200 }];
    expect(managementDetails([perk({ slabs })], 'M1', active, teamOf)).toEqual([]);
    const more: ActiveSales = new Map([['A1', { closer: 45, fronter: 0 }]]);
    expect(managementDetails([perk({ slabs })], 'M1', more, teamOf)[0].amount).toBe(9000);
    // stepped: 20 to 39 at 100, 40 to 45 at 200
    expect(managementDetails([perk({ slabs, mode: 'stepped' })], 'M1', more, teamOf)[0].amount).toBe(20 * 100 + 6 * 200);
  });
  it('pays nobody who is not named, and nothing when switched off', () => {
    expect(managementDetails([perk()], 'A1', active, teamOf)).toEqual([]);
    expect(managementDetails([perk({ enabled: false })], 'M1', active, teamOf)).toEqual([]);
  });
});
