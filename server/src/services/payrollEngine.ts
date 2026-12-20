/**
 * The payroll engine: one employee, one month, no database.
 *
 *   Net = A (gross earned) + B (additions) − C (deductions)
 *
 * A splits the month into rate periods (one per salary_structures row in
 * force during the month) and pays each MonthlySalary_p / DaysOfMonth ×
 * PaidDays_p, where PaidDays_p = Days_p − NotJoined_p − Unpaid_p. A is
 * rounded once; its component lines are rounded individually and the
 * remainder goes on Basic, so every section reconciles to the rupee.
 */
import { addDays, daysBetweenInclusive, monthBounds, workingDaysBetween, type ISODate } from '../lib/dates.js';
import type { PayrollSettings } from './settings.js';
import { BASIC_KEY, componentsOf, type StructureComponent } from './salaryComponents.js';

export interface EngineStructure {
  id: number;
  effectiveFrom: ISODate;
  basicSalary: number;
  houseRent: number;
  medicalAllowance: number;
  petrolAllowance: number;
  otherAllowance: number;
  grossSalary: number;
  pfApplicable: boolean;
  eobiApplicable: boolean;
  whtApplicable: boolean;
  /** the row's section A components; absent or null = the five fixed columns above */
  components?: StructureComponent[] | null;
}

/** Unpaid leave placed on specific days (when a caller has per-date data). */
export interface EngineUnpaidDay {
  date: ISODate;
  days: number;
}

export interface EngineManualLine {
  section: 'B' | 'C';
  component: string;
  amount: number;
}

export interface EngineInput {
  /** 'YYYY-MM' */
  month: string;
  dateOfJoining: ISODate;
  /** set for someone who left: days after it are not paid */
  lastWorkingDay?: ISODate | null;
  structures: EngineStructure[];
  /**
   * Unpaid leave days in this month (from leaveUnpaid.unpaidDaysByMonth). Without
   * per-date data they are taken from the end of the month: the latest rate
   * period first, spilling into earlier periods when it has too few payable days.
   */
  unpaidDays: number;
  /** optional exact placement; when given it replaces `unpaidDays` */
  unpaidDates?: EngineUnpaidDay[];
  settings: PayrollSettings;
  /** used when settings.prorationBasis = 'working' */
  weekendDays: number[];
  holidays: ISODate[];
  /** outstanding loan/advance balance and the monthly installment, if any */
  loan: { balance: number; installment: number } | null;
  manualLines: EngineManualLine[];
  /** computed additions, e.g. the sales incentive; paid in B before manual lines */
  autoAdditions?: Array<{ component: string; amount: number }>;
  /** computed deductions, e.g. the incentive of cancelled sales; taken in C before the loan */
  autoDeductions?: Array<{ component: string; amount: number }>;
  /** the month's attendance, when the company cuts pay for it (settings.attendance.enabled) */
  attendance?: EngineAttendance | null;
  /**
   * Where the person stands in the tax year, for settings.taxMethod = 'yearly'.
   * Absent = nothing before this month, and the months left are counted to June.
   */
  taxYear?: EngineTaxYear | null;
}

export interface EngineAttendance {
  absent: number;
  halfDays: number;
  lates: number;
  /** days the person left early */
  earlyLeft?: number;
  /** days on leave (approved, or set by hand on the attendance sheet) */
  leave?: number;
  /** paid leave days the person still has, to use before pay is cut; absent or 0 = none */
  leaveBalance?: number;
}

/**
 * The days of pay to cut once the monthly adjustment is taken off: nothing
 * when the adjustment covers the total, and a left-over part of a day smaller
 * than `ignoreBelow` is dropped (5.25 → 5, 5.75 stays with 0.75).
 */
export function afterAdjustment(total: number, adjustment: number, ignoreBelow?: number | null): number {
  const left = Math.round((total - adjustment) * 1000) / 1000;
  if (left <= 0) return 0;
  const whole = Math.floor(left);
  return ignoreBelow && left - whole < ignoreBelow - 1e-9 ? whole : left;
}

/**
 * How much of the month's absence the paid leave balance covers: absent days
 * first, then half days (half a leave day each). Leave is used in half days.
 */
export function coverWithLeave(att: { absent: number; halfDays: number }, balance: number): { absent: number; halfDays: number; days: number } {
  let left = Math.max(0, Math.floor(balance * 2) / 2);
  const absent = Math.min(att.absent, left);
  left -= absent;
  const halfDays = Math.min(att.halfDays, Math.floor(left / 0.5));
  return { absent, halfDays, days: absent + halfDays * 0.5 };
}

export interface EngineTaxYear {
  /** taxable pay on this tax year's earlier payslips */
  taxableSoFar: number;
  /** tax already cut on them */
  taxSoFar: number;
  /** months after this one still to be paid in the tax year (0 for a leaver's last month) */
  monthsLeft: number;
}

export interface EnginePeriod {
  structureId: number;
  from: ISODate;
  to: ISODate;
  monthlyGross: number;
  /** days in the period on the proration basis */
  days: number;
  notJoined: number;
  unpaid: number;
  paidDays: number;
  /** unrounded amount this period contributes to A */
  amount: number;
}

export interface EngineLine {
  section: 'A' | 'B' | 'C';
  component: string;
  amount: number;
  isManual: boolean;
  sortOrder: number;
}

export interface EngineResult {
  basis: 'calendar' | 'working';
  calendarDays: number;
  workingDays: number;
  /** DaysOfMonth on the chosen basis */
  daysOfMonth: number;
  periods: EnginePeriod[];
  currentSalaryDays: number;
  newSalaryDays: number;
  notJoinedDays: number;
  unpaidDays: number;
  lines: EngineLine[];
  grossA: number;
  totalB: number;
  totalC: number;
  net: number;
  /** pay that tax was worked on this month: A + B, less attendance cuts and the tax-free medical */
  taxable: number;
  /** the tax-free part of the medical allowance this month */
  medicalExempt: number;
  /** days of pay cut for attendance, by reason; all zero when attendance does not cut pay */
  attendanceCut: AttendanceCut;
  /** the yearly tax working, when that method was used */
  taxWorking: { expectedYear: number; taxForYear: number; taxSoFar: number; monthsLeft: number } | null;
  /** things a reviewer should know (no rate for part of the month, loan capped, …) */
  warnings: string[];
}

export const A_COMPONENTS = ['Basic', 'House rent', 'Medical', 'Petrol', 'Other'] as const;
export interface AttendanceCut {
  absent: number;
  halfDays: number;
  lates: number;
  /** days of pay cut */
  days: number;
  amount: number;
  /** days taken from the person's paid leave instead of being cut */
  leaveDays: number;
  earlyLeft?: number;
  /** leave days counted like absent days */
  leave?: number;
  /** with a monthly adjustment: the month's total in days before it, and the days it took off */
  total?: number;
  adjusted?: number;
}

export const ATTENDANCE_COMPONENTS = { absent: 'Absent days', leave: 'Leave days', halfDays: 'Half days', lates: 'Late arrivals', earlyLeft: 'Early leaving' } as const;
export const AUTO_C_COMPONENTS = ['Provident fund', 'EOBI', 'Withholding tax', 'Absent days', 'Leave days', 'Half days', 'Late arrivals', 'Early leaving', 'Loan / advance'] as const;
/**
 * The lines every payslip lists, in order, also when the amount is zero, so a
 * reader sees what was looked at and not only what was paid or cut.
 */
export const STANDARD_LINES: Record<'A' | 'B' | 'C', readonly string[]> = {
  A: ['Basic', 'House rent', 'Medical', 'Stipend'],
  B: ['Sales incentive', 'Fronter incentive', 'Overtime', 'Bonus', 'Arrears', 'Traveling allowance'],
  C: ['Withholding tax', 'Provident fund', 'EOBI', 'Absent days', 'Leave days', 'Half days', 'Late arrivals', 'Early leaving', 'Loan / advance'],
};

/** A payslip's lines with the standard ones added at zero where the payslip has none; standard lines first. */
export function withStandardLines<T extends { section: string; component: string; amount: number }>(
  lines: T[],
): Array<{ section: 'A' | 'B' | 'C'; component: string; amount: number }> {
  const out: Array<{ section: 'A' | 'B' | 'C'; component: string; amount: number }> = [];
  for (const section of ['A', 'B', 'C'] as const) {
    const mine = lines.filter((l) => l.section === section);
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    for (const name of STANDARD_LINES[section]) {
      const found = mine.filter((l) => same(l.component, name));
      if (found.length === 0) out.push({ section, component: name, amount: 0 });
      for (const l of found) out.push({ section, component: l.component, amount: l.amount });
    }
    for (const l of mine) if (!STANDARD_LINES[section].some((n) => same(n, l.component))) out.push({ section, component: l.component, amount: l.amount });
  }
  return out;
}

export const B_SUGGESTIONS = [
  'Incentive',
  'Overtime',
  'Arrears',
  'Stipend',
  'Traveling allowance',
  'Bonus',
  'Gratuity',
  'Internet / mobile',
  'Waived amount',
] as const;


/** Annual tax on annual taxable income from the slabs: fixed + rate% × (income − from). */
export function annualTax(income: number, slabs: PayrollSettings['whtSlabs']): number {
  if (income <= 0) return 0;
  const slab = slabs.find((s) => income > s.from && (s.to === null || income <= s.to)) ?? slabs[0];
  if (!slab) return 0;
  return slab.fixed + (slab.rate / 100) * (income - slab.from);
}

/** Monthly withholding tax for a month's taxable pay, annualized ×12 then ÷12. */
export function monthlyWht(monthlyTaxable: number, slabs: PayrollSettings['whtSlabs']): number {
  return Math.round(annualTax(monthlyTaxable * 12, slabs) / 12);
}

/** July of the tax year a month falls in: '2026-12' → '2026-07', '2027-03' → '2026-07'. */
export function taxYearStart(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return `${m >= 7 ? y : y - 1}-07`;
}

/** Months after `month` up to June, the end of its tax year: December → 6, June → 0. */
export function monthsToTaxYearEnd(month: string): number {
  const m = Number(month.split('-')[1]);
  return m >= 7 ? 18 - m : 6 - m;
}

/**
 * This month's tax on the yearly method: the tax on what the person is
 * expected to earn in the tax year, less what was already cut, spread evenly
 * over this month and the months left.
 */
export function yearlyWht(
  i: { taxableSoFar: number; taxSoFar: number; taxableNow: number; regularMonthly: number; monthsLeft: number },
  slabs: PayrollSettings['whtSlabs'],
): { tax: number; expectedYear: number; taxForYear: number } {
  const expectedYear = i.taxableSoFar + i.taxableNow + i.regularMonthly * i.monthsLeft;
  const taxForYear = annualTax(expectedYear, slabs);
  const tax = Math.max(0, Math.round((taxForYear - i.taxSoFar) / (i.monthsLeft + 1)));
  return { tax, expectedYear: Math.round(expectedYear), taxForYear: Math.round(taxForYear) };
}

/** The tax-free part of a medical allowance: up to `percent` of basic. */
export function medicalExemption(medical: number, basic: number, percent: number): number {
  if (percent <= 0 || medical <= 0 || basic <= 0) return 0;
  return Math.min(medical, Math.round((basic * percent) / 100));
}

/**
 * Pay for overtime hours: the month's pay ÷ days of the month ÷ hours in a
 * day gives the ordinary hourly rate; overtime is that times the multiplier.
 */
export function overtimePay(hours: number, monthlyBase: number, daysOfMonth: number, rules: PayrollSettings['overtime']): number {
  if (hours <= 0 || monthlyBase <= 0 || daysOfMonth <= 0 || rules.hoursPerDay <= 0) return 0;
  return Math.round((monthlyBase / daysOfMonth / rules.hoursPerDay) * rules.multiplier * hours);
}

export function computePayslip(input: EngineInput): EngineResult {
  const { month, settings } = input;
  const { start, end } = monthBounds(month);
  const basis = settings.prorationBasis;
  const calendarDays = daysBetweenInclusive(start, end);
  const workingDays = workingDaysBetween(start, end, input.weekendDays, input.holidays);
  const count = (from: ISODate, to: ISODate) =>
    from > to ? 0 : basis === 'working' ? workingDaysBetween(from, to, input.weekendDays, input.holidays) : daysBetweenInclusive(from, to);
  const daysOfMonth = basis === 'working' ? workingDays : calendarDays;
  const warnings: string[] = [];

  /* Rate periods ---------------------------------------------------- */
  const sorted = [...input.structures].sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : 1));
  const inForce = sorted.filter((s, i) => {
    const next = sorted[i + 1];
    const until = next ? addDays(next.effectiveFrom, -1) : end;
    return s.effectiveFrom <= end && until >= start;
  });
  const firstPayable = input.dateOfJoining > start ? input.dateOfJoining : start;
  if (inForce.length > 0 && inForce[0].effectiveFrom > firstPayable) {
    warnings.push(`No salary structure before ${inForce[0].effectiveFrom}; those days are not paid`);
  }

  const periods: EnginePeriod[] = inForce.map((s, i) => {
    const next = inForce[i + 1];
    const from = s.effectiveFrom > start ? s.effectiveFrom : start;
    const to = next ? addDays(next.effectiveFrom, -1) : end;
    const days = count(from, to);
    const notJoinedTo = addDays(input.dateOfJoining, -1);
    const beforeJoining = input.dateOfJoining > from ? count(from, notJoinedTo < to ? notJoinedTo : to) : 0;
    // days after the last working day are not paid, like days before joining
    const leftFrom = input.lastWorkingDay ? addDays(input.lastWorkingDay, 1) : null;
    const afterLeaving = leftFrom && leftFrom <= to ? count(leftFrom > from ? leftFrom : from, to) : 0;
    const notJoined = Math.min(days, beforeJoining + afterLeaving);
    return { structureId: s.id, from, to, monthlyGross: s.grossSalary, days, notJoined, unpaid: 0, paidDays: 0, amount: 0 };
  });
  if (input.lastWorkingDay && input.lastWorkingDay < end) {
    warnings.push(`Left on ${input.lastWorkingDay}; paid up to that day`);
  }

  /* Unpaid days: by date when known, else from the end of the month */
  const payableOf = (p: EnginePeriod) => Math.max(0, p.days - p.notJoined);
  if (input.unpaidDates && input.unpaidDates.length > 0) {
    for (const u of input.unpaidDates) {
      const p = periods.find((x) => u.date >= x.from && u.date <= x.to);
      if (p) p.unpaid += u.days;
    }
  } else {
    let left = Math.max(0, input.unpaidDays);
    for (let i = periods.length - 1; i >= 0 && left > 0; i--) {
      const take = Math.min(left, payableOf(periods[i]));
      periods[i].unpaid += take;
      left -= take;
    }
    if (left > 0) warnings.push(`${left} unpaid leave days fall outside the paid days of the month`);
  }

  for (const p of periods) {
    const payable = payableOf(p);
    if (p.unpaid > payable) p.unpaid = payable;
    p.paidDays = payable - p.unpaid;
    p.amount = daysOfMonth > 0 ? (p.monthlyGross / daysOfMonth) * p.paidDays : 0;
  }

  /* A: rounded once, components rounded, remainder on Basic --------- */
  const grossA = Math.round(periods.reduce((n, p) => n + p.amount, 0));
  const byId = new Map(inForce.map((s) => [s.id, s]));
  // every component's share of the paid days, by name, in the order the rows list them;
  // older rows give Basic, House rent, Medical, Petrol, Other (the fixed columns)
  const exact = new Map<string, number>();
  const medicalNames = new Set<string>();
  for (const p of periods) {
    const s = byId.get(p.structureId)!;
    for (const c of componentsOf(s)) {
      if (c.key === BASIC_KEY) continue;
      if (c.key === 'medical') medicalNames.add(c.name);
      exact.set(c.name, (exact.get(c.name) ?? 0) + (daysOfMonth > 0 ? (c.amount / daysOfMonth) * p.paidDays : 0));
    }
  }
  const others = [...exact].map(([component, amount]) => ({ component, amount: Math.round(amount) }));
  const basic = grossA - others.reduce((n, l) => n + l.amount, 0);
  const lines: EngineLine[] = [];
  let order = 0;
  // a month paid only as a training stipend has no Basic
  if (basic !== 0) lines.push({ section: 'A', component: 'Basic', amount: basic, isManual: false, sortOrder: order++ });
  for (const o of others) if (o.amount !== 0) lines.push({ section: 'A', ...o, isManual: false, sortOrder: order++ });

  /* B: computed additions, then manual ---------------------------------- */
  const autoB = (input.autoAdditions ?? []).filter((l) => l.amount !== 0);
  const manualB = input.manualLines.filter((l) => l.section === 'B');
  const totalB = autoB.reduce((n, l) => n + l.amount, 0) + manualB.reduce((n, l) => n + l.amount, 0);
  for (const l of autoB) lines.push({ section: 'B', component: l.component, amount: l.amount, isManual: false, sortOrder: order++ });
  for (const l of manualB) lines.push({ section: 'B', component: l.component, amount: l.amount, isManual: true, sortOrder: order++ });

  /* C: statutory, attendance, loan, manual ---------------------------- */
  const latest = inForce[inForce.length - 1];
  const paidAnyDay = periods.some((p) => p.paidDays > 0);
  const auto: Array<{ component: string; amount: number }> = [];
  if (latest?.pfApplicable) {
    const pf = Math.round((basic * settings.pfPercentOfBasic) / 100);
    if (pf > 0) auto.push({ component: 'Provident fund', amount: pf });
  }
  if (latest?.eobiApplicable && paidAnyDay && settings.eobiEmployeeAmount > 0) {
    auto.push({ component: 'EOBI', amount: settings.eobiEmployeeAmount });
  }

  // Attendance: each reason costs days of pay at the latest daily rate, and
  // never more in total than was earned in A.
  const rules = settings.attendance;
  const att = input.attendance;
  const attendanceCut: AttendanceCut = { absent: 0, halfDays: 0, lates: 0, days: 0, amount: 0, leaveDays: 0 };
  const attendanceLines: Array<{ component: string; amount: number }> = [];
  if (rules?.enabled && att && latest && daysOfMonth > 0) {
    const daily = latest.grossSalary / daysOfMonth;
    // paid leave the person still has goes first, up to the month's limit when
    // one is set; only what it does not cover is cut
    const adjusting = rules.adjustmentDays != null;
    const covered = adjusting || rules.useLeaveFirst === false ? { absent: 0, halfDays: 0, days: 0 } : coverWithLeave(att, Math.min(att.leaveBalance ?? 0, rules.leaveDaysPerMonth ?? Infinity));
    attendanceCut.leaveDays = covered.days;
    const earlyLeft = att.earlyLeft ?? 0;
    // leave days count like absent days only with the adjustment, and never
    // the unpaid leave days that proration has already left out of the pay
    const leave = adjusting && rules.countLeaveDays ? Math.max(0, (att.leave ?? 0) - Math.max(0, input.unpaidDays)) : 0;
    const parts: Array<[keyof typeof ATTENDANCE_COMPONENTS, number, number]> = [
      ['absent', att.absent, (att.absent - covered.absent) * rules.absentDays],
      ['leave', leave, leave * rules.absentDays],
      ['halfDays', att.halfDays, (att.halfDays - covered.halfDays) * rules.halfDayDays],
      ['lates', att.lates, rules.latesPerCut > 0 ? Math.floor(att.lates / rules.latesPerCut) * rules.lateCutDays : 0],
      ['earlyLeft', earlyLeft, earlyLeft * (rules.earlyLeftDays ?? 0)],
    ];
    // with the adjustment: the rupees each reason is cut, worked out together so they add up
    let shared: number[] | null = null;
    if (adjusting) {
      // the sheet's way: add everything up in days, take the adjustment off,
      // and cut what is left. The cut is shared over the reasons by the days
      // each one added, so ten lates show as more than one half day.
      const total = Math.round(parts.reduce((n, p) => n + p[2], 0) * 1000) / 1000;
      const toCut = afterAdjustment(total, rules.adjustmentDays ?? 0, rules.ignorePartBelow);
      attendanceCut.total = total;
      attendanceCut.adjusted = Math.round((total - toCut) * 1000) / 1000;
      const whole = Math.round(daily * toCut);
      const exact = parts.map((p) => (total > 0 ? (whole * p[2]) / total : 0));
      shared = exact.map((x) => Math.floor(x));
      // the rupees lost to rounding down go to the largest remainders
      let rest = whole - shared.reduce((n, x) => n + x, 0);
      const order = exact.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0]);
      for (const [, i] of order) {
        if (rest <= 0) break;
        shared[i]++;
        rest--;
      }
      for (const p of parts) p[2] = total > 0 ? (p[2] * toCut) / total : 0;
    }
    let room = Math.max(0, grossA);
    parts.forEach(([key, times, days], i) => {
      if (key !== 'leave' && key !== 'earlyLeft') attendanceCut[key] = times;
      else if (times > 0) attendanceCut[key] = times;
      if (days <= 0) return;
      const amount = Math.min(room, shared ? shared[i] : Math.round(daily * days));
      if (amount <= 0) return;
      room -= amount;
      attendanceCut.days += days;
      attendanceCut.amount += amount;
      attendanceLines.push({ component: ATTENDANCE_COMPONENTS[key], amount });
    });
    attendanceCut.days = Math.round(attendanceCut.days * 1000) / 1000;
    if (attendanceCut.amount > 0 || attendanceCut.leaveDays > 0 || (attendanceCut.adjusted ?? 0) > 0) {
      const said = [
        att.absent ? `${att.absent} absent` : '',
        leave ? `${leave} on leave` : '',
        att.halfDays ? `${att.halfDays} half day${att.halfDays === 1 ? '' : 's'}` : '',
        att.lates ? `${att.lates} late` : '',
        earlyLeft ? `${earlyLeft} left early` : '',
      ].filter(Boolean);
      const fromLeave = adjusting
        ? `${attendanceCut.total} day${attendanceCut.total === 1 ? '' : 's'} in all, ${attendanceCut.adjusted} adjusted. `
        : attendanceCut.leaveDays > 0
          ? `${attendanceCut.leaveDays} day${attendanceCut.leaveDays === 1 ? '' : 's'} taken from paid leave. `
          : '';
      warnings.push(`Attendance: ${said.join(', ')}. ${fromLeave}${attendanceCut.days} day${attendanceCut.days === 1 ? '' : 's'} of pay cut`);
    }
  }

  // Tax is worked on what was really earned: attendance cuts come off, and so
  // does the tax-free part of the medical allowance.
  const medical = others.filter((o) => medicalNames.has(o.component)).reduce((n, o) => n + o.amount, 0);
  const medicalExempt = medicalExemption(medical, basic, settings.medicalExemptPercentOfBasic ?? 0);
  const taxable = Math.max(0, grossA + totalB - attendanceCut.amount - medicalExempt);
  let taxWorking: EngineResult['taxWorking'] = null;
  if (latest?.whtApplicable) {
    let wht: number;
    if (settings.taxMethod === 'monthly') {
      wht = monthlyWht(taxable, settings.whtSlabs);
    } else {
      const leftThisMonth = !!input.lastWorkingDay && input.lastWorkingDay <= end;
      const monthsLeft = leftThisMonth ? 0 : (input.taxYear?.monthsLeft ?? monthsToTaxYearEnd(month));
      const full = componentsOf(latest);
      const fullBasic = full.find((c) => c.key === BASIC_KEY)?.amount ?? 0;
      const fullMedical = full.filter((c) => c.key === 'medical').reduce((n, c) => n + c.amount, 0);
      const regularMonthly = Math.max(0, latest.grossSalary - medicalExemption(fullMedical, fullBasic, settings.medicalExemptPercentOfBasic ?? 0));
      const taxSoFar = input.taxYear?.taxSoFar ?? 0;
      const y = yearlyWht({ taxableSoFar: input.taxYear?.taxableSoFar ?? 0, taxSoFar, taxableNow: taxable, regularMonthly, monthsLeft }, settings.whtSlabs);
      wht = y.tax;
      taxWorking = { expectedYear: y.expectedYear, taxForYear: y.taxForYear, taxSoFar, monthsLeft };
    }
    if (wht > 0) auto.push({ component: 'Withholding tax', amount: wht });
  }
  auto.push(...attendanceLines);
  auto.push(...(input.autoDeductions ?? []).filter((l) => l.amount !== 0));
  const manualC = input.manualLines.filter((l) => l.section === 'C');
  const cSoFar = auto.reduce((n, l) => n + l.amount, 0) + manualC.reduce((n, l) => n + l.amount, 0);
  if (input.loan && input.loan.balance > 0 && input.loan.installment > 0) {
    const want = Math.min(input.loan.installment, input.loan.balance);
    const room = Math.max(0, grossA + totalB - cSoFar);
    const take = Math.min(want, room);
    if (take < want) warnings.push(`Loan installment reduced from ${want} to ${take} so net pay is not negative`);
    if (take > 0) auto.push({ component: 'Loan / advance', amount: take });
  }
  for (const l of auto) lines.push({ section: 'C', ...l, isManual: false, sortOrder: order++ });
  for (const l of manualC) lines.push({ section: 'C', component: l.component, amount: l.amount, isManual: true, sortOrder: order++ });
  const totalC = lines.filter((l) => l.section === 'C').reduce((n, l) => n + l.amount, 0);

  const net = grossA + totalB - totalC;
  if (net < 0) warnings.push(`Net pay is negative (${net})`);

  return {
    basis,
    calendarDays,
    workingDays,
    daysOfMonth,
    periods,
    currentSalaryDays: periods[0]?.paidDays ?? 0,
    newSalaryDays: periods.slice(1).reduce((n, p) => n + p.paidDays, 0),
    // days of this month before joining, whether or not a rate period covers them
    // (a salary that starts on the joining date leaves those days outside every period)
    notJoinedDays: input.dateOfJoining > start ? count(start, addDays(input.dateOfJoining, -1) < end ? addDays(input.dateOfJoining, -1) : end) : 0,
    unpaidDays: periods.reduce((n, p) => n + p.unpaid, 0),
    lines,
    grossA,
    totalB,
    totalC,
    net,
    taxable,
    medicalExempt,
    attendanceCut,
    taxWorking,
    warnings,
  };
}
