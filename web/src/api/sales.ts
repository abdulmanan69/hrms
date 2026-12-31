/** Typed fetchers for sales and incentives. Paths are relative to /api/v1. */
import { api, type Paged } from '../lib/api';

export type SaleRole = 'closer' | 'fronter';

export interface Slab {
  from: number;
  rate: number;
}
export interface Plan {
  mode: 'reached' | 'stepped' | 'daily';
  slabs: Slab[];
  /** a sale cancelled more than this many days after the sale still counts and is paid; within them, it earns nothing. null = not set */
  cancelPaidDays?: number | null;
}
/** A slab structure HR made for some people of one role: they are paid by its slabs in place of the role's own. */
export interface Structure extends Plan {
  id: string;
  name: string;
  role: SaleRole;
  sipIds: string[];
}
export interface IncentivePlan {
  /** the slabs of everyone who is on no structure */
  closer: Plan;
  fronter: Plan;
  structures?: Structure[];
  /** names of the people on the structures, by SIP ID (for people who run sales) */
  names?: Record<string, string>;
  includeInPayroll: boolean;
}

export interface RewardTier {
  from: number;
  amount: number;
}
export interface DiscountTier {
  upTo: number;
  amount: number;
}
/** Same shape as RewardRule in server/src/services/settings.ts */
export interface RewardRule {
  id: string;
  name: string;
  enabled: boolean;
  client: string;
  role: SaleRole | 'all';
  sipIds: string[];
  daysLimit: number | null;
  rewardPct: number;
  grossTiers: RewardTier[];
  discountTiers: DiscountTier[];
  discountOn: 'current' | 'last';
  dpPctTiers: RewardTier[];
  dpTargetTiers: RewardTier[];
  deductCancelled: boolean;
  /** per day: a day with `from` sales or more pays `amount` */
  dailyTiers?: RewardTier[];
  /** once a month: `sales` or more sales each with a discount of `upTo` or less pay `amount` */
  discountCountTiers?: DiscountCountTier[];
  /** % of the incentive a sale earned, paid again when its first monthly payment is received */
  firstPaymentPct?: number;
  /** once a month: `sales` or more sales each with a down payment of `from` or more pay `amount` */
  dpCountTiers?: Array<{ sales: number; from: number; amount: number }>;
}
export interface DiscountCountTier {
  sales: number;
  upTo: number;
  amount: number;
}
/** A prize HR gives by hand: what each place wins and the sales a winner needs to be paid. */
export interface AwardType {
  id: string;
  name: string;
  amounts: number[];
  minSales: number | null;
  every: 'week' | 'month';
}
/** A perk for management: named people are paid on the active (not cancelled) sales of others. */
export interface ManagementPerk {
  id: string;
  name: string;
  enabled: boolean;
  /** who is paid */
  sipIds: string[];
  role: SaleRole;
  /** whose sales: the whole company, the people who report to the person paid, or named people */
  of: 'everyone' | 'team' | 'people';
  fromSipIds: string[];
  mode: 'reached' | 'stepped';
  slabs: Slab[];
}
export interface RewardSettings {
  rules: RewardRule[];
  awards?: AwardType[];
  management?: ManagementPerk[];
}
export interface GivenAward {
  id: number;
  sipId: string;
  name: string;
  awardId: string;
  award: string;
  place: number;
  amount: number;
  minSales: number | null;
  note: string | null;
  /** 'manual' when HR gave it, else the system that sent it */
  source?: string;
  /** the winner's counted sales in the month so far */
  sold: number;
  /** false while the bench is not reached: payroll leaves it out */
  paid: boolean;
}

export interface SaleDetails {
  client: string | null;
  discount: number | null;
  downPayment: number | null;
  cancelledOn: string | null;
  firstPaymentOn: string | null;
}

export interface SalesPerson {
  sipId: string;
  name: string;
  department: string | null;
  designation: string | null;
  closer: number;
  fronter: number;
  /** the sales the incentive is worked out on: without the cancelled ones that earn nothing */
  closerCounted: number;
  fronterCounted: number;
  value: number;
  closerIncentive: number;
  fronterIncentive: number;
  incentive: number;
  closerToNext: number | null;
  fronterToNext: number | null;
  /** the slab structure the person is on for each role; null = the role's own slabs */
  closerStructure: string | null;
  fronterStructure: string | null;
}

export interface SalesSummary {
  month: string;
  closed: boolean;
  plan: IncentivePlan;
  totals: { closer: number; fronter: number; incentive: number; value: number; people: number; voided: number };
  byDay: Array<{ date: string; closer: number; fronter: number }>;
  people: SalesPerson[];
}

export interface Sale {
  id: number;
  sipId: string;
  name: string;
  department: string | null;
  role: SaleRole;
  saleDate: string;
  source: string;
  context: string;
  externalRef: string | null;
  externalUser: string | null;
  reference: string | null;
  amount: number | null;
  client: string | null;
  discount: number | null;
  downPayment: number | null;
  cancelledOn: string | null;
  firstPaymentOn: string | null;
  note: string | null;
  status: 'confirmed' | 'void';
  voidReason: string | null;
  createdAt: string;
}

export interface IncentiveResult {
  sales: number;
  amount: number;
  slab: Slab | null;
  steps: Array<{ from: number; to: number | null; rate: number; count: number; amount: number }>;
  toNext: number | null;
  daily?: boolean;
}

export interface PersonMonth {
  month: string;
  counts: { closer: number; fronter: number };
  incentive: { closer: IncentiveResult; fronter: IncentiveResult; total: number };
  plan: IncentivePlan;
  /** the slab structure the person is on for each role; null = the role's own slabs */
  structure?: { closer: string | null; fronter: string | null };
  sales: Sale[];
}

export const salesApi = {
  summary: (month: string) => api<SalesSummary>('/sales/summary', { query: { month } }),
  list: (q: { month?: string; sipId?: string; role?: string; status?: string; search?: string; page?: number }) =>
    api<Paged<Sale>>('/sales', { query: { ...q, pageSize: 50 } }),
  create: (body: { sipId: string; fronterSipId?: string | null; saleDate: string; reference?: string | null; amount?: number | null; note?: string | null; client?: string | null; discount?: number | null; downPayment?: number | null }) =>
    api<{ data: Sale[] }>('/sales', { method: 'POST', body }),
  void: (id: number, reason: string) => api(`/sales/${id}/void`, { method: 'POST', body: { reason } }),
  restore: (id: number) => api(`/sales/${id}/restore`, { method: 'POST', body: {} }),
  details: (id: number, body: Partial<SaleDetails>) => api(`/sales/${id}/details`, { method: 'PUT', body }),
  /** the clients the CRM sent, and any other a sale carries; `sent` says what the CRM last sent */
  clients: () => api<{ data: string[]; sent?: { count: number; system: string | null; updatedAt: string | null } }>('/sales/clients'),
  rewards: () => api<RewardSettings>('/sales/rewards'),
  saveRewards: (body: RewardSettings) => api<RewardSettings>('/sales/rewards', { method: 'PUT', body }),
  awards: (month: string) => api<{ month: string; closed: boolean; data: GivenAward[] }>('/sales/awards', { query: { month } }),
  giveAward: (body: { awardId: string; sipId: string; month: string; place: number; note?: string | null }) => api('/sales/awards', { method: 'POST', body }),
  takeAward: (id: number) => api(`/sales/awards/${id}`, { method: 'DELETE' }),
  plan: () => api<IncentivePlan>('/sales/plan'),
  savePlan: (plan: IncentivePlan) => api<IncentivePlan>('/sales/plan', { method: 'PUT', body: plan }),
  person: (sipId: string, month: string) => api<PersonMonth>(`/sales/people/${encodeURIComponent(sipId)}`, { query: { month } }),
};

export const ROLE_LABEL: Record<SaleRole, string> = { closer: 'Closer', fronter: 'Fronter' };

export function currentMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
