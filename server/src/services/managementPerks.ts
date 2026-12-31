/**
 * Perks for management: named people are paid on the active sales of others.
 * Pure: no database.
 *
 * A perk says who is paid, whose sales count (the whole company, the people
 * who report to the person paid, or named people), which credits (closer or
 * fronter) and the slabs. A sale is active while it is not cancelled by the
 * end of the month; the month's active sales are counted once, when its
 * payroll is computed.
 */
import { computeIncentive, type SaleRole } from './incentives.js';
import type { RewardDetail } from './clientRewards.js';
import type { ManagementPerk } from './settings.js';

/** Active sales in the month per person and role. */
export type ActiveSales = Map<string, Record<SaleRole, number>>;

/** The people whose sales a perk counts for one person paid. */
export function sourcesOf(perk: ManagementPerk, sipId: string, everyone: string[], teamOf: (lead: string) => string[]): string[] {
  if (perk.of === 'everyone') return everyone;
  if (perk.of === 'team') return teamOf(sipId);
  return [...new Set(perk.fromSipIds)];
}

/** What the enabled perks pay one person for the month, each with its working. */
export function managementDetails(perks: ManagementPerk[], sipId: string, active: ActiveSales, teamOf: (lead: string) => string[]): RewardDetail[] {
  const out: RewardDetail[] = [];
  const everyone = [...active.keys()];
  for (const perk of perks) {
    if (!perk.enabled || !perk.sipIds.includes(sipId)) continue;
    const from = sourcesOf(perk, sipId, everyone, teamOf);
    const n = from.reduce((sum, id) => sum + (active.get(id)?.[perk.role] ?? 0), 0);
    const amount = computeIncentive(n, { mode: perk.mode, slabs: perk.slabs }).amount;
    if (amount <= 0) continue;
    const whose = perk.of === 'everyone' ? 'the company' : perk.of === 'team' ? `the team (${from.length} ${from.length === 1 ? 'person' : 'people'})` : `${from.length} named ${from.length === 1 ? 'person' : 'people'}`;
    out.push({ kind: 'management', rule: perk.name, role: perk.role, basis: `${n} active ${perk.role === 'closer' ? 'sale' : 'transfer'}${n === 1 ? '' : 's'} of ${whose}`, amount });
  }
  return out;
}
