import { describe, expect, it } from 'vitest';
import { afterAdjustment, annualTax, computePayslip, coverWithLeave, medicalExemption, withStandardLines, monthsToTaxYearEnd, overtimePay, taxYearStart, yearlyWht, type EngineInput, type EngineStructure } from './payrollEngine.js';
import { DEFAULT_SETTINGS, type PayrollSettings } from './settings.js';

function structure(id: number, effectiveFrom: string, parts: Partial<EngineStructure>): EngineStructure {
  const s = {
    id,
    effectiveFrom,
    basicSalary: 0,
    houseRent: 0,
    medicalAllowance: 0,
    petrolAllowance: 0,
    otherAllowance: 0,
    pfApplicable: false,
    eobiApplicable: false,
    whtApplicable: false,
    ...parts,
  };
  return { ...s, grossSalary: s.basicSalary + s.houseRent + s.medicalAllowance + s.petrolAllowance + s.otherAllowance };
}

function input(over: Partial<EngineInput>): EngineInput {
  return {
    month: '2026-07',
    dateOfJoining: '2025-01-01',
    structures: [],
    unpaidDays: 0,
    settings: DEFAULT_SETTINGS.payroll,
    weekendDays: [0, 6],
    holidays: [],
    loan: null,
    manualLines: [],
    ...over,
  };
}

const sum = (xs: Array<{ amount: number }>) => xs.reduce((n, l) => n + l.amount, 0);

describe('payroll engine', () => {
  it('reproduces the design worked example: 50,000 to 60,000 from 16 July', () => {
    // PF 10% of an earned basic of 30,000 = 3,000; one flat slab gives WHT 1,200 a month.
    const settings: PayrollSettings = {
      pfPercentOfBasic: 10,
      eobiEmployeeAmount: 370,
      whtSlabs: [
        { from: 0, to: 600_000, fixed: 0, rate: 0 },
        { from: 600_000, to: null, fixed: 14_400, rate: 0 },
      ],
      prorationBasis: 'calendar',
    };
    const flags = { pfApplicable: true, eobiApplicable: true, whtApplicable: true };
    const r = computePayslip(
      input({
        settings,
        structures: [
          structure(1, '2025-01-01', { basicSalary: 30_000, houseRent: 15_000, medicalAllowance: 5_000, ...flags }),
          structure(2, '2026-07-16', { basicSalary: 30_000, houseRent: 20_000, medicalAllowance: 5_000, petrolAllowance: 5_000, ...flags }),
        ],
        loan: { balance: 10_000, installment: 2_000 },
        manualLines: [
          { section: 'B', component: 'Overtime', amount: 3_000 },
          { section: 'B', component: 'Incentive', amount: 5_000 },
        ],
      }),
    );

    expect(r.daysOfMonth).toBe(31);
    expect(r.periods.map((p) => [p.from, p.to, p.monthlyGross, p.paidDays])).toEqual([
      ['2026-07-01', '2026-07-15', 50_000, 15],
      ['2026-07-16', '2026-07-31', 60_000, 16],
    ]);
    expect(r.currentSalaryDays).toBe(15);
    expect(r.newSalaryDays).toBe(16);
    expect(r.grossA).toBe(55_161);
    expect(r.totalB).toBe(8_000);
    const c = Object.fromEntries(r.lines.filter((l) => l.section === 'C').map((l) => [l.component, l.amount]));
    expect(c).toEqual({ 'Provident fund': 3_000, EOBI: 370, 'Withholding tax': 1_200, 'Loan / advance': 2_000 });
    expect(r.totalC).toBe(6_570);
    expect(r.net).toBe(56_591);
    // every section reconciles to the rupee
    expect(sum(r.lines.filter((l) => l.section === 'A'))).toBe(r.grossA);
    expect(sum(r.lines.filter((l) => l.section === 'B'))).toBe(r.totalB);
    expect(r.grossA + r.totalB - r.totalC).toBe(r.net);
  });

  it('pays someone who left mid-month up to their last working day', () => {
    const r = computePayslip(
      input({
        month: '2026-11',
        dateOfJoining: '2024-01-01',
        lastWorkingDay: '2026-11-15',
        structures: [structure(1, '2024-01-01', { basicSalary: 60_000, houseRent: 24_000, medicalAllowance: 6_000 })],
      }),
    );
    expect(r.periods[0].paidDays).toBe(15);
    expect(r.grossA).toBe(45_000); // 90,000 / 30 × 15
    expect(r.warnings.some((w) => w.includes('Left on 2026-11-15'))).toBe(true);
  });

  it('pays a mid-month joiner only from the joining date', () => {
    const r = computePayslip(
      input({
        month: '2026-11',
        dateOfJoining: '2026-11-11',
        structures: [structure(1, '2026-11-11', { basicSalary: 60_000, houseRent: 24_000, medicalAllowance: 6_000 })],
      }),
    );
    expect(r.daysOfMonth).toBe(30);
    // Nov 1–10 are before joining, even though the structure itself starts on the joining date
    expect(r.notJoinedDays).toBe(10);
    expect(r.periods[0].paidDays).toBe(20);
    expect(r.grossA).toBe(60_000); // 90,000 / 30 × 20
    expect(sum(r.lines.filter((l) => l.section === 'A'))).toBe(60_000);
  });

  it('counts days before joining as not joined when the structure starts earlier', () => {
    const r = computePayslip(
      input({
        month: '2026-11',
        dateOfJoining: '2026-11-21',
        structures: [structure(1, '2026-11-01', { basicSalary: 30_000 })],
      }),
    );
    expect(r.notJoinedDays).toBe(20);
    expect(r.currentSalaryDays).toBe(10);
    expect(r.grossA).toBe(10_000);
  });

  it('takes unpaid days from the end of the month: the increment period first', () => {
    const r = computePayslip(
      input({
        structures: [
          structure(1, '2025-01-01', { basicSalary: 31_000 }),
          structure(2, '2026-07-16', { basicSalary: 62_000 }),
        ],
        unpaidDays: 4,
      }),
    );
    expect(r.unpaidDays).toBe(4);
    expect(r.periods[0].unpaid).toBe(0);
    expect(r.periods[1].unpaid).toBe(4);
    expect(r.currentSalaryDays).toBe(15);
    expect(r.newSalaryDays).toBe(12);
    expect(r.grossA).toBe(15 * 1_000 + 12 * 2_000);
  });

  it('spills unpaid days into the earlier period and allows half days', () => {
    const r = computePayslip(
      input({
        structures: [
          structure(1, '2025-01-01', { basicSalary: 31_000 }),
          structure(2, '2026-07-30', { basicSalary: 62_000 }),
        ],
        unpaidDays: 3.5,
      }),
    );
    // 30–31 Jul has 2 payable days; the other 1.5 come off the old rate
    expect(r.periods[1].unpaid).toBe(2);
    expect(r.periods[0].unpaid).toBe(1.5);
    expect(r.grossA).toBe(27_500);
  });

  it('places unpaid days by date when per-date data is given', () => {
    const r = computePayslip(
      input({
        structures: [
          structure(1, '2025-01-01', { basicSalary: 31_000 }),
          structure(2, '2026-07-16', { basicSalary: 62_000 }),
        ],
        unpaidDays: 0,
        unpaidDates: [
          { date: '2026-07-07', days: 1 },
          { date: '2026-07-08', days: 0.5 },
          { date: '2026-07-31', days: 1 },
        ],
      }),
    );
    expect(r.periods[0].unpaid).toBe(1.5);
    expect(r.periods[1].unpaid).toBe(1);
    expect(r.grossA).toBe(13.5 * 1_000 + 15 * 2_000);
  });

  it('prorates on working days when configured', () => {
    const r = computePayslip(
      input({
        settings: { ...DEFAULT_SETTINGS.payroll, prorationBasis: 'working' },
        month: '2026-11',
        dateOfJoining: '2026-11-16',
        structures: [structure(1, '2026-01-01', { basicSalary: 42_000 })],
      }),
    );
    // November 2026: 21 working days (Mon–Fri); 16–30 Nov has 11
    expect(r.daysOfMonth).toBe(21);
    expect(r.currentSalaryDays).toBe(11);
    expect(r.grossA).toBe(22_000);
  });

  it('never deducts more loan than the balance and keeps net from going negative', () => {
    const r = computePayslip(
      input({
        structures: [structure(1, '2025-01-01', { basicSalary: 31_000 })],
        loan: { balance: 1_500, installment: 5_000 },
      }),
    );
    expect(r.lines.find((l) => l.component === 'Loan / advance')?.amount).toBe(1_500);

    const r2 = computePayslip(
      input({
        structures: [structure(1, '2025-01-01', { basicSalary: 31_000 })],
        loan: { balance: 100_000, installment: 50_000 },
      }),
    );
    expect(r2.lines.find((l) => l.component === 'Loan / advance')?.amount).toBe(31_000);
    expect(r2.net).toBe(0);
    expect(r2.warnings.length).toBe(1);
  });

  it('applies the default withholding slabs', () => {
    expect(annualTax(600_000, DEFAULT_SETTINGS.payroll.whtSlabs)).toBe(0);
    expect(annualTax(1_200_000, DEFAULT_SETTINGS.payroll.whtSlabs)).toBe(6_000);
    expect(annualTax(2_200_000, DEFAULT_SETTINGS.payroll.whtSlabs)).toBe(116_000);
  });
});

describe('tax on the yearly method', () => {
  const slabs = DEFAULT_SETTINGS.payroll.whtSlabs;
  const wht = (r: ReturnType<typeof computePayslip>) => r.lines.find((l) => l.component === 'Withholding tax')?.amount ?? 0;
  const noMedical: PayrollSettings = { ...DEFAULT_SETTINGS.payroll, medicalExemptPercentOfBasic: 0 };
  // 150,000 a month = 1,800,000 a year: tax 6,000 + 11% of 600,000 = 72,000, so 6,000 a month
  const s150 = structure(1, '2025-01-01', { basicSalary: 150_000, whtApplicable: true });

  it('knows the tax year runs July to June', () => {
    expect(taxYearStart('2026-12')).toBe('2026-07');
    expect(taxYearStart('2027-03')).toBe('2026-07');
    expect(taxYearStart('2026-07')).toBe('2026-07');
    expect(monthsToTaxYearEnd('2026-07')).toBe(11);
    expect(monthsToTaxYearEnd('2026-12')).toBe(6);
    expect(monthsToTaxYearEnd('2027-06')).toBe(0);
  });

  it('gives the same monthly tax as before for a steady salary', () => {
    const july = computePayslip(input({ month: '2026-07', structures: [s150], settings: noMedical }));
    expect(wht(july)).toBe(6_000);
    const december = computePayslip(
      input({ month: '2026-12', structures: [s150], settings: noMedical, taxYear: { taxableSoFar: 750_000, taxSoFar: 30_000, monthsLeft: 6 } }),
    );
    expect(wht(december)).toBe(6_000);
  });

  it('spreads the tax on a bonus over the rest of the year instead of taxing the month as if it repeated', () => {
    const bonus = { section: 'B' as const, component: 'Bonus', amount: 150_000 };
    const taxYear = { taxableSoFar: 750_000, taxSoFar: 30_000, monthsLeft: 6 };
    const yearly = computePayslip(input({ month: '2026-12', structures: [s150], settings: noMedical, manualLines: [bonus], taxYear }));
    // the year becomes 1,950,000: tax 88,500, less 30,000 cut, over 7 months
    expect(wht(yearly)).toBe(Math.round((88_500 - 30_000) / 7));
    const monthly = computePayslip(input({ month: '2026-12', structures: [s150], settings: { ...noMedical, taxMethod: 'monthly' }, manualLines: [bonus] }));
    expect(wht(monthly)).toBe(Math.round(annualTax(3_600_000, slabs) / 12));
    expect(wht(yearly)).toBeLessThan(wht(monthly));
  });

  it('never goes below zero when more was already cut than the year owes', () => {
    const y = yearlyWht({ taxableSoFar: 750_000, taxSoFar: 30_000, taxableNow: 150_000, regularMonthly: 150_000, monthsLeft: 0 }, slabs);
    expect(y.expectedYear).toBe(900_000);
    expect(y.tax).toBe(0); // 900,000 a year owes 3,000; 30,000 was already cut
  });

  it('counts a mid-year joiner from the month they joined', () => {
    // joins in January at 150,000: six months = 900,000 a year, tax 3,000, so 500 a month
    const r = computePayslip(input({ month: '2027-01', dateOfJoining: '2027-01-01', structures: [structure(1, '2027-01-01', { basicSalary: 150_000, whtApplicable: true })], settings: noMedical }));
    expect(wht(r)).toBe(500);
  });
});

describe('medical allowance', () => {
  it('is tax free up to 10% of basic', () => {
    expect(medicalExemption(15_000, 90_000, 10)).toBe(9_000);
    expect(medicalExemption(5_000, 90_000, 10)).toBe(5_000);
    expect(medicalExemption(15_000, 90_000, 0)).toBe(0);
  });

  it('lowers the pay that tax is worked on', () => {
    const s = structure(1, '2025-01-01', { basicSalary: 90_000, houseRent: 45_000, medicalAllowance: 15_000, whtApplicable: true });
    const r = computePayslip(input({ structures: [s] }));
    expect(r.medicalExempt).toBe(9_000);
    expect(r.taxable).toBe(141_000);
    // 141,000 × 12 = 1,692,000: 6,000 + 11% of 492,000 = 60,120 a year
    expect(r.lines.find((l) => l.component === 'Withholding tax')?.amount).toBe(5_010);
  });
});

describe('attendance cuts', () => {
  const on: PayrollSettings = { ...DEFAULT_SETTINGS.payroll, attendance: { enabled: true, absentDays: 1, halfDayDays: 0.5, latesPerCut: 3, lateCutDays: 1, useLeaveFirst: true } };
  // 62,000 in a 31-day month: 2,000 a day
  const s = structure(1, '2025-01-01', { basicSalary: 62_000 });
  const cut = (r: ReturnType<typeof computePayslip>, c: string) => r.lines.find((l) => l.component === c)?.amount ?? 0;

  it('does nothing while the rule is off', () => {
    const r = computePayslip(input({ structures: [s], attendance: { absent: 3, halfDays: 2, lates: 9 } }));
    expect(r.attendanceCut.amount).toBe(0);
    expect(r.net).toBe(62_000);
  });

  it('cuts a day for an absence, half for a half day, and a day for every three lates', () => {
    const r = computePayslip(input({ structures: [s], settings: on, attendance: { absent: 2, halfDays: 1, lates: 7 } }));
    expect(cut(r, 'Absent days')).toBe(4_000);
    expect(cut(r, 'Half days')).toBe(1_000);
    expect(cut(r, 'Late arrivals')).toBe(4_000); // 7 lates = 2 cuts
    expect(r.attendanceCut).toEqual({ absent: 2, halfDays: 1, lates: 7, days: 4.5, amount: 9_000, leaveDays: 0 });
    expect(r.net).toBe(53_000);
    expect(r.taxable).toBe(53_000);
  });

  it('does not cut for one or two lates', () => {
    const r = computePayslip(input({ structures: [s], settings: on, attendance: { absent: 0, halfDays: 0, lates: 2 } }));
    expect(r.lines.some((l) => l.section === 'C')).toBe(false);
  });

  it('uses up paid leave before it cuts pay', () => {
    expect(coverWithLeave({ absent: 3, halfDays: 2 }, 10)).toEqual({ absent: 3, halfDays: 2, days: 4 });
    expect(coverWithLeave({ absent: 3, halfDays: 2 }, 2)).toEqual({ absent: 2, halfDays: 0, days: 2 });
    expect(coverWithLeave({ absent: 1, halfDays: 2 }, 1.5)).toEqual({ absent: 1, halfDays: 1, days: 1.5 });
    expect(coverWithLeave({ absent: 3, halfDays: 0 }, 0)).toEqual({ absent: 0, halfDays: 0, days: 0 });

    // 3 absent with 2 leave days left: 2 come from leave, 1 is cut
    const r = computePayslip(input({ structures: [s], settings: on, attendance: { absent: 3, halfDays: 0, lates: 0, leaveBalance: 2 } }));
    expect(r.attendanceCut.leaveDays).toBe(2);
    expect(cut(r, 'Absent days')).toBe(2_000);
    expect(r.net).toBe(60_000);

    // enough leave: nothing is cut
    const covered = computePayslip(input({ structures: [s], settings: on, attendance: { absent: 2, halfDays: 1, lates: 0, leaveBalance: 8 } }));
    expect(covered.attendanceCut).toMatchObject({ leaveDays: 2.5, amount: 0 });
    expect(covered.net).toBe(62_000);

    // lates are never covered by leave
    const late = computePayslip(input({ structures: [s], settings: on, attendance: { absent: 0, halfDays: 0, lates: 3, leaveBalance: 8 } }));
    expect(cut(late, 'Late arrivals')).toBe(2_000);

    // the company can turn it off
    const off = computePayslip(input({ structures: [s], settings: { ...on, attendance: { ...on.attendance, useLeaveFirst: false } }, attendance: { absent: 3, halfDays: 0, lates: 0, leaveBalance: 2 } }));
    expect(cut(off, 'Absent days')).toBe(6_000);
  });

  it('never cuts more than was earned', () => {
    const r = computePayslip(input({ structures: [s], settings: on, attendance: { absent: 40, halfDays: 0, lates: 0 } }));
    expect(cut(r, 'Absent days')).toBe(62_000);
    expect(r.net).toBe(0);
  });
});

describe('overtime', () => {
  it('pays hours at twice the ordinary hourly rate', () => {
    // 62,000 in a 31-day month, 8-hour day: 250 an hour, 500 for overtime
    expect(overtimePay(10, 62_000, 31, { multiplier: 2, hoursPerDay: 8, base: 'gross' })).toBe(5_000);
    expect(overtimePay(1.5, 62_000, 31, { multiplier: 1.5, hoursPerDay: 8, base: 'gross' })).toBe(563);
    expect(overtimePay(0, 62_000, 31, { multiplier: 2, hoursPerDay: 8, base: 'gross' })).toBe(0);
  });
});

describe('a monthly limit on paid leave for absences', () => {
  it('covers absences up to the limit and cuts the rest', () => {
    // 6 absent and 1 half day, plenty of leave, 2 days a month allowed
    const covered = coverWithLeave({ absent: 6, halfDays: 1 }, Math.min(20, 2));
    expect(covered).toEqual({ absent: 2, halfDays: 0, days: 2 });
  });
});

describe('the full list of payslip lines', () => {
  it('adds the standard lines at zero and keeps the rest after them', () => {
    const full = withStandardLines([
      { section: 'A', component: 'Basic', amount: 24000 },
      { section: 'A', component: 'Petrol', amount: 3000 },
      { section: 'B', component: 'Bonus', amount: 5000 },
      { section: 'B', component: 'Eid gift', amount: 1000 },
      { section: 'C', component: 'Absent days', amount: 6000 },
    ]);
    expect(full.filter((l) => l.section === 'A').map((l) => [l.component, l.amount])).toEqual([
      ['Basic', 24000],
      ['House rent', 0],
      ['Medical', 0],
      ['Stipend', 0],
      ['Petrol', 3000],
    ]);
    expect(full.find((l) => l.component === 'Withholding tax')?.amount).toBe(0);
    expect(full.filter((l) => l.section === 'B').at(-1)?.component).toBe('Eid gift');
    // nothing is added to or taken from the totals
    expect(full.reduce((n, l) => n + l.amount, 0)).toBe(39000);
  });
});

describe('the monthly adjustment', () => {
  // the attendance sheet's way: a late or an early leaving is a quarter day, a
  // half shift half a day, leave and absence a day; two days come off the total
  // and a left-over part under three quarters of a day is let go
  const rules: PayrollSettings = {
    ...DEFAULT_SETTINGS.payroll,
    attendance: { enabled: true, absentDays: 1, halfDayDays: 0.5, latesPerCut: 1, lateCutDays: 0.25, useLeaveFirst: true, leaveDaysPerMonth: 2, earlyLeftDays: 0.25, adjustmentDays: 2, countLeaveDays: true, ignorePartBelow: 0.75 },
  };
  // 62,000 in a 31-day month: 2,000 a day
  const s = structure(1, '2025-01-01', { basicSalary: 62_000 });
  const run = (attendance: Parameters<typeof computePayslip>[0]['attendance']) => computePayslip(input({ structures: [s], settings: rules, attendance })).attendanceCut;

  it('works the days left after the adjustment', () => {
    expect(afterAdjustment(7.25, 2, 0.75)).toBe(5);
    expect(afterAdjustment(7.75, 2, 0.75)).toBe(5.75);
    expect(afterAdjustment(3.5, 2, 0.75)).toBe(1);
    expect(afterAdjustment(0.75, 2, 0.75)).toBe(0);
    expect(afterAdjustment(2.5, 2, 0.75)).toBe(0);
    expect(afterAdjustment(7.25, 2, null)).toBe(5.25);
  });

  it('adds lates, early leavings, half shifts, leave and absences, then takes two days off', () => {
    // 4 absent + 10 lates (2.5) + 1 early (0.25) + 1 half (0.5) = 7.25, less 2 = 5.25, cut 5
    expect(run({ absent: 4, halfDays: 1, lates: 10, earlyLeft: 1 })).toMatchObject({ total: 7.25, adjusted: 2.25, days: 5, amount: 10_000, leaveDays: 0 });
    // 7 absent + 1 early + 1 half = 7.75, less 2 = 5.75, all of it cut
    expect(run({ absent: 7, halfDays: 1, lates: 0, earlyLeft: 1 })).toMatchObject({ total: 7.75, adjusted: 2, days: 5.75, amount: 11_500 });
    // 5 casual leave + 2 absent = 7, less 2 = 5
    expect(run({ absent: 2, halfDays: 0, lates: 0, leave: 5 })).toMatchObject({ total: 7, days: 5, amount: 10_000, leave: 5 });
  });

  it('shares the cut over the reasons by the days each one added', () => {
    const r = computePayslip(input({ structures: [s], settings: rules, attendance: { absent: 4, halfDays: 1, lates: 10, earlyLeft: 1 } }));
    const of = (c: string) => r.lines.find((l) => l.component === c)?.amount ?? 0;
    // 10,000 over 4 : 0.5 : 2.5 : 0.25 days out of 7.25
    expect([of('Absent days'), of('Half days'), of('Late arrivals'), of('Early leaving')]).toEqual([5_517, 690, 3_448, 345]);
    expect(of('Absent days') + of('Half days') + of('Late arrivals') + of('Early leaving')).toBe(10_000);
  });

  it('cuts nothing when the adjustment covers the month, whatever leave balance there is', () => {
    expect(run({ absent: 2, halfDays: 0, lates: 0, leaveBalance: 0 })).toMatchObject({ total: 2, adjusted: 2, days: 0, amount: 0, leaveDays: 0 });
    expect(run({ absent: 0, halfDays: 1, lates: 1 })).toMatchObject({ total: 0.75, adjusted: 0.75, days: 0, amount: 0 });
  });
});
