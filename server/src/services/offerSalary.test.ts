import { describe, expect, it } from 'vitest';
import { computePayslip, type EngineStructure } from './payrollEngine.js';
import { offerSalaryRows, rowValues } from './offerSalary.js';
import { DEFAULT_SALARY_COMPONENTS } from './salaryComponents.js';
import { DEFAULT_SETTINGS } from './settings.js';

const A = DEFAULT_SALARY_COMPONENTS.sectionA;

describe('salary rows from an offer with a training stipend', () => {
  it('gives none without a stipend or without a training start', () => {
    expect(offerSalaryRows({ amount: 40000 }, '2027-01-04', A)).toEqual([]);
    expect(offerSalaryRows({ amount: 40000, stipend: 15000 }, '2027-01-04', A)).toEqual([]);
  });

  it('pays the stipend through training and the salary from the next day', () => {
    const rows = offerSalaryRows({ amount: 40000, stipend: 15000, trainingStart: '2027-01-04', trainingEnd: '2027-01-17' }, '2027-01-04', A);
    expect(rows.map((r) => [r.effectiveFrom, r.grossSalary, r.statutory])).toEqual([
      ['2027-01-04', 15000, false],
      ['2027-01-18', 40000, true],
    ]);
    expect(rows[0].components).toEqual([{ key: 'stipend', name: 'Stipend', amount: 15000 }]);
    expect(rows[1].components.reduce((n, c) => n + c.amount, 0)).toBe(40000);
  });

  it('leaves the salary to HR when the training has no end date', () => {
    const rows = offerSalaryRows({ amount: 40000, stipend: 15000, trainingStart: '2027-01-04' }, '2027-01-04', A);
    expect(rows).toHaveLength(1);
    expect(rows[0].grossSalary).toBe(15000);
  });

  it('pays only the salary to someone who joins after the training', () => {
    const rows = offerSalaryRows({ amount: 40000, stipend: 15000, trainingStart: '2027-01-04', trainingEnd: '2027-01-10' }, '2027-01-11', A);
    expect(rows.map((r) => [r.effectiveFrom, r.grossSalary])).toEqual([['2027-01-11', 40000]]);
  });

  it('shows on the payslip as a Stipend line beside the salary for the rest of the month', () => {
    const rows = offerSalaryRows({ amount: 40000, stipend: 15000, trainingStart: '2027-01-04', trainingEnd: '2027-01-17' }, '2027-01-04', A);
    const structures: EngineStructure[] = rows.map((r, i) => ({ id: i + 1, ...rowValues(r) }));
    const r = computePayslip({
      month: '2027-01',
      dateOfJoining: '2027-01-04',
      structures,
      unpaidDays: 0,
      settings: { ...DEFAULT_SETTINGS.payroll, attendance: { ...DEFAULT_SETTINGS.payroll.attendance, enabled: false } },
      weekendDays: [0, 6],
      holidays: [],
      loan: null,
      manualLines: [],
    });
    // 14 training days at 15,000 and 14 days at 40,000, of a 31-day month
    const stipend = Math.round((15000 / 31) * 14);
    expect(r.lines.find((l) => l.component === 'Stipend')?.amount).toBe(stipend);
    expect(r.grossA).toBe(Math.round((15000 / 31) * 14 + (40000 / 31) * 14));
    expect(r.lines.filter((l) => l.section === 'A').reduce((n, l) => n + l.amount, 0)).toBe(r.grossA);
    expect(r.notJoinedDays).toBe(3);
  });
});
