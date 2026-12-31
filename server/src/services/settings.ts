import { eq } from 'drizzle-orm';
import type { DbOrTx } from '../db/client.js';
import { settings } from '../db/schema.js';
import { DEFAULT_ATTENDANCE, type AttendanceSettings } from './attendance.js';
import { DEFAULT_SALARY_COMPONENTS, type SalaryComponentSettings } from './salaryComponents.js';
import { DEFAULT_LISTS, type ListSettings } from './lists.js';
import { DEFAULT_APPLY_FORM, type ApplyFormSettings } from './applyForm.js';

/**
 * Payroll rules. Defaults follow common Pakistani practice and the Finance Act
 * 2025 salaried slabs; HR/finance must confirm them in Payroll settings before
 * the first real run (they are open questions in the system design).
 */
export interface PayrollSettings {
  /** employee Provident Fund share, percent of basic salary */
  pfPercentOfBasic: number;
  /** fixed monthly EOBI employee contribution, PKR */
  eobiEmployeeAmount: number;
  /**
   * Annual withholding tax slabs on taxable salary. For annual income in
   * (from, to]: tax = fixed + rate% × (income − from). `to` null = no ceiling.
   */
  whtSlabs: Array<{ from: number; to: number | null; fixed: number; rate: number }>;
  /** proration basis for section A */
  prorationBasis: 'calendar' | 'working';
  /**
   * How the monthly tax is worked out.
   *   yearly   the tax year (July to June) as a whole: tax on what the person
   *            is expected to earn in it, less tax already cut, spread over
   *            the months left. A bonus month is not over-taxed and every
   *            month corrects the ones before it.
   *   monthly  each month alone: tax on (this month × 12) ÷ 12
   */
  taxMethod: 'yearly' | 'monthly';
  /** medical allowance is tax free up to this percent of basic; 0 = fully taxed */
  medicalExemptPercentOfBasic: number;
  /** pay cut for attendance, worked out from the attendance sheet */
  attendance: AttendanceCutRules;
  /** how an hour of overtime is paid, when hours are entered on a payslip */
  overtime: OvertimeRules;
}

export interface OvertimeRules {
  /** times the ordinary hourly rate; the law's rate is 2 */
  multiplier: number;
  /** hours in a normal working day, to turn a day's pay into an hourly rate */
  hoursPerDay: number;
  /** what the hourly rate is taken from */
  base: 'gross' | 'basic';
}

export interface AttendanceCutRules {
  /** off = attendance never changes pay */
  enabled: boolean;
  /** days of pay cut for one absent day */
  absentDays: number;
  /** days of pay cut for one half day */
  halfDayDays: number;
  /** this many late arrivals in the month cost `lateCutDays` of pay; 0 = lates are not cut */
  latesPerCut: number;
  lateCutDays: number;
  /**
   * An absent day or half day with no leave applied first uses up the
   * person's paid leave; pay is cut only once that is finished.
   */
  useLeaveFirst: boolean;
  /**
   * The most paid leave one month's absences may use (e.g. 2 days a month);
   * the rest of the absence is cut. Empty = as much as the person has left.
   */
  leaveDaysPerMonth?: number | null;
  /** days of pay cut for one day the person left early; 0 or empty = not cut */
  earlyLeftDays?: number;
  /**
   * The monthly adjustment: this many days come off the month's total for
   * everyone before pay is cut (e.g. 2). When set it takes the place of
   * "use paid leave first": no leave balance is needed or used.
   */
  adjustmentDays?: number | null;
  /** with the adjustment: a leave day counts like an absent day, so the adjustment is the only paid leave */
  countLeaveDays?: boolean;
  /**
   * With the adjustment: a part of a day smaller than this that is left over
   * is not cut (0.75: 5.25 days cut 5, 5.75 days cut 5.75). Empty = every part is cut.
   */
  ignorePartBelow?: number | null;
}

export interface LeaveSettings {
  /** 0 = Sunday … 6 = Saturday; days that do not count as leave */
  weekendDays: number[];
  /** public holidays, 'YYYY-MM-DD'; not counted as leave */
  holidays: string[];
  /** what each holiday is, by date ('Eid ul Fitr') */
  holidayNames?: Record<string, string>;
  /** the weekend as it was earlier: up to and including `until` the weekend days were `days` */
  weekendHistory?: { until: string; days: number[] }[];
}

/** One slab: from this many sales in the month, PKR `rate` per sale. */
export interface IncentiveSlab {
  from: number;
  rate: number;
}

/**
 * How one role earns its monthly sales incentive. Sales below the first
 * slab's `from` earn nothing (the target).
 *   reached: every sale is paid at the rate of the highest slab reached
 *   stepped: each sale is paid at the rate of the slab it falls in
 *   daily:   each day is paid one amount, by the number of sales that day;
 *            a slab's `rate` is then the amount for the whole day
 */
export interface IncentivePlan {
  mode: 'reached' | 'stepped' | 'daily';
  slabs: IncentiveSlab[];
  /**
   * Cancelled sales: a sale cancelled more than this many days after the sale
   * date still counts and is paid; one cancelled within these days earns
   * nothing. Absent or null = the plan says nothing: a perk rule decides, and
   * without one a cancelled sale earns nothing.
   */
  cancelPaidDays?: number | null;
}

/**
 * A slab structure HR made for some people of one role: the people named in
 * it are paid by its slabs in place of the role's own.
 */
export interface IncentiveStructure extends IncentivePlan {
  id: string;
  name: string;
  role: 'closer' | 'fronter';
  /** SIP IDs of the people on this structure */
  sipIds: string[];
}

export interface IncentiveSettings {
  /** the slabs of everyone who is on no structure */
  closer: IncentivePlan;
  fronter: IncentivePlan;
  /** HR's own structures; a person is on at most one per role */
  structures?: IncentiveStructure[];
  /** add the incentive to payslips (section B) automatically */
  includeInPayroll: boolean;
}

/** Reached at `from` and above: the highest tier reached pays its amount (PKR). */
export interface RewardTier {
  from: number;
  amount: number;
}

/** A discount of `upTo` or less earns `amount` (PKR); the lowest tier that fits pays. */
export interface DiscountTier {
  upTo: number;
  amount: number;
}

/**
 * What the sales of one client (or all), one role (or both) and named people
 * (or everyone) earn on top of the normal incentive (services/clientRewards.ts).
 */
export interface RewardRule {
  id: string;
  name: string;
  enabled: boolean;
  /** the client's name as the sales carry it; empty = every client */
  client: string;
  role: 'closer' | 'fronter' | 'all';
  /** the people it is for; empty = everyone */
  sipIds: string[];
  /** a sale cancelled within this many days earns nothing; null = whenever it is cancelled */
  daysLimit: number | null;
  /** % of the normal incentive these sales earned, paid on top; 0 = none */
  rewardPct: number;
  /** by the number of sales made in the month, cancelled ones included */
  grossTiers: RewardTier[];
  /** per sale, by the discount given */
  discountTiers: DiscountTier[];
  /** the discount reward is paid on this month's sales, or on last month's */
  discountOn: 'current' | 'last';
  /** per sale, by its down payment as a % of the sale value, once the first monthly payment is received */
  dpPctTiers: RewardTier[];
  /** by the total down payment of last month's sales */
  dpTargetTiers: RewardTier[];
  /** take back the incentive of an earlier month's sale when it is cancelled within the days limit */
  deductCancelled: boolean;
  /** per day: a day with `from` sales or more pays `amount`; the days of the month are added */
  dailyTiers?: RewardTier[];
  /** once a month: `sales` or more sales each with a discount of `upTo` or less pay `amount` */
  discountCountTiers?: DiscountCountTier[];
  /** % of the incentive a sale earned, paid again in the month its first monthly payment is received; 0 = none */
  firstPaymentPct?: number;
  /** once a month: `sales` or more sales each with a down payment of `from` or more pay `amount` */
  dpCountTiers?: DpCountTier[];
}

/** `sales` or more sales, each with a down payment of `from` or more, earn `amount` (PKR) for the month. */
export interface DpCountTier {
  sales: number;
  from: number;
  amount: number;
}

/** `sales` or more sales, each with a discount of `upTo` or less, earn `amount` (PKR) for the month. */
export interface DiscountCountTier {
  sales: number;
  upTo: number;
  amount: number;
}

/**
 * A prize HR gives by hand to named people (best calls of the week, top QA of
 * the month): what each place wins, and the sales a winner needs to be paid.
 */
export interface AwardType {
  id: string;
  name: string;
  /** PKR by place: first, second, third... */
  amounts: number[];
  /** the winner's counted sales in the month must reach this to be paid; null = no bench */
  minSales: number | null;
  every: 'week' | 'month';
}

/**
 * A perk for management: named people are paid on the active sales of others
 * (services/managementPerks.ts). A sale is active while it is not cancelled.
 */
export interface ManagementPerk {
  id: string;
  name: string;
  enabled: boolean;
  /** who is paid */
  sipIds: string[];
  /** which credits are counted; a sale has one closer credit, so 'closer' counts each sale once */
  role: 'closer' | 'fronter';
  /** whose sales: the whole company, the people who report to the person paid, or named people */
  of: 'everyone' | 'team' | 'people';
  /** the people whose sales count, when `of` is 'people' */
  fromSipIds: string[];
  /** reached = every sale at the rate of the highest slab reached; stepped = each sale at the rate of its own slab */
  mode: 'reached' | 'stepped';
  /** from this many active sales, PKR a sale; one slab from 1 is a fixed amount a sale */
  slabs: Array<{ from: number; rate: number }>;
}

export interface RewardSettings {
  /** prizes given by hand (table perk_awards holds who won) */
  awards?: AwardType[];
  rules: RewardRule[];
  /** perks for management on the active sales of others */
  management?: ManagementPerk[];
}

export interface CompanySettings {
  name: string;
  currency: string;
}

export const DEFAULT_SETTINGS = {
  payroll: {
    pfPercentOfBasic: 8.33,
    eobiEmployeeAmount: 370,
    whtSlabs: [
      { from: 0, to: 600_000, fixed: 0, rate: 0 },
      { from: 600_000, to: 1_200_000, fixed: 0, rate: 1 },
      { from: 1_200_000, to: 2_200_000, fixed: 6_000, rate: 11 },
      { from: 2_200_000, to: 3_200_000, fixed: 116_000, rate: 20 },
      { from: 3_200_000, to: 4_100_000, fixed: 316_000, rate: 25 },
      { from: 4_100_000, to: 5_600_000, fixed: 541_000, rate: 29 },
      { from: 5_600_000, to: 7_000_000, fixed: 976_000, rate: 32 },
      { from: 7_000_000, to: null, fixed: 1_424_000, rate: 35 },
    ],
    prorationBasis: 'calendar',
    taxMethod: 'yearly',
    medicalExemptPercentOfBasic: 10,
    // off until HR has checked the attendance sheet is right for everyone
    attendance: { enabled: false, absentDays: 1, halfDayDays: 0.5, latesPerCut: 3, lateCutDays: 1, useLeaveFirst: true },
    overtime: { multiplier: 2, hoursPerDay: 8, base: 'gross' },
  } satisfies PayrollSettings as PayrollSettings,
  leave: { weekendDays: [0, 6], holidays: [] } satisfies LeaveSettings as LeaveSettings,
  // no slabs = no incentive until HR sets the rates
  incentives: {
    closer: { mode: 'reached', slabs: [] },
    fronter: { mode: 'reached', slabs: [] },
    includeInPayroll: true,
  } satisfies IncentiveSettings as IncentiveSettings,
  // no rules = sales earn the normal incentive only, and a cancelled sale still counts
  saleRewards: { rules: [] } satisfies RewardSettings as RewardSettings,
  // the client list another system (the CRM) sent, for the client choice in the perk rules
  saleClients: { names: [] } as { names: string[]; system?: string; updatedAt?: string },
  company: { name: 'WaveTech', currency: 'PKR' } satisfies CompanySettings as CompanySettings,
  attendance: DEFAULT_ATTENDANCE as AttendanceSettings,
  salaryComponents: DEFAULT_SALARY_COMPONENTS as SalaryComponentSettings,
  // pick lists HR chooses from in forms (services/lists.ts)
  lists: DEFAULT_LISTS as ListSettings,
  // the form applicants fill through an application link (services/applyForm.ts)
  applyForm: DEFAULT_APPLY_FORM as ApplyFormSettings,
  // the terms a candidate reads and signs under on the offer link (routes/offer.ts)
  offer: {
    terms:
      'This offer is for the position and the monthly gross salary stated above. Salary is paid monthly, after the deductions required by law and by company policy.\n\nYour employment starts on the joining date and begins with a probation period. The offer depends on your original CNIC and documents being checked.\n\nBy signing, you accept this offer and confirm that the information you gave us is true.',
  } as { terms: string },
  // the company's own wording for the ready-made candidate messages; an empty
  // one means the built-in wording (web: pages/recruitment/messages.tsx)
  messages: { interview: '', offer: '', rejection: '', hire: '' } as MessageTemplates,
  // the company logo as a base64 PNG, empty when there is none (services/logo.ts)
  logo: { png: '' } as { png: string },
};

export type MessageTemplates = { interview: string; offer: string; rejection: string; hire: string };

export type SettingKey = keyof typeof DEFAULT_SETTINGS;
type SettingValue<K extends SettingKey> = (typeof DEFAULT_SETTINGS)[K];

export async function getSetting<K extends SettingKey>(tx: DbOrTx, key: K): Promise<SettingValue<K>> {
  const [row] = await tx.select().from(settings).where(eq(settings.key, key));
  return { ...DEFAULT_SETTINGS[key], ...((row?.value as object) ?? {}) } as SettingValue<K>;
}

export async function setSetting<K extends SettingKey>(
  tx: DbOrTx,
  key: K,
  value: SettingValue<K>,
  userId: number | null,
): Promise<void> {
  await tx
    .insert(settings)
    .values({ key, value, updatedBy: userId })
    .onConflictDoUpdate({ target: [settings.companyId, settings.key], set: { value, updatedBy: userId, updatedAt: new Date() } });
}
