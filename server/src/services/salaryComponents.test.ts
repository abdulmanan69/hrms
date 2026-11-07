import { describe, expect, it } from 'vitest';
import { computePayslip, type EngineStructure } from './payrollEngine.js';
import { DEFAULT_SETTINGS } from './settings.js';
import { DEFAULT_SALARY_COMPONENTS, componentsOf, legacyColumns, sectionAProblems, splitGross, type StructureComponent } from './salaryComponents.js';

const A = DEFAULT_SALARY_COMPONENTS.sectionA;

function row(id: number, effectiveFrom: string, comps: StructureComponent[], flags: Partial<EngineStructure> = {}): EngineStructure {
  const legacy = legacyColumns(comps);
  return {
    id,
    effectiveFrom,
    ...legacy,
    grossSalary: comps.reduce((n, c) => n + c.amount, 0),
    pfApplicable: false,
    eobiApplicable: false,
    whtApplicable: false,
    components: comps,
    ...flags,
  };
}

const base = {
  month: '2026-07',
  dateOfJoining: '2025-01-01',
  unpaidDays: 0,
  settings: DEFAULT_SETTINGS.payroll,
  weekendDays: [0, 6],
  holidays: [],
  loan: null,
  manualLines: [],
};

describe('salary components', () => {
  it('splits a gross by percentage and the parts add up exactly', () => {
    const parts = splitGross(85_000, A);
    expect(parts.map((p) => [p.name, p.amount])).toEqual([
      ['Basic', 56_669],
      ['House rent', 22_670],
      ['Medical', 5_661],
    ]);
    expect(parts.reduce((n, p) => n + p.amount, 0)).toBe(85_000);
    for (const g of [1, 33_333, 99_999, 1_234_567]) expect(splitGross(g, A).reduce((n, p) => n + p.amount, 0)).toBe(g);
  });

  it('checks the setup', () => {
    expect(sectionAProblems(A)).toEqual([]);
    expect(sectionAProblems([{ key: 'hra', name: 'HRA', percent: 100 }])[0]).toMatch(/Basic must stay/);
    expect(sectionAProblems([...A, { key: 'fuel', name: 'Fuel', percent: 5 }])[0]).toMatch(/add up to 105%/);
  });

  it('keeps an old row as the five fixed columns', () => {
    const old = { basicSalary: 30_000, houseRent: 15_000, medicalAllowance: 5_000, petrolAllowance: 0, otherAllowance: 0 };
    expect(componentsOf(old).map((c) => c.name)).toEqual(['Basic', 'House rent', 'Medical', 'Petrol', 'Other']);
    expect(componentsOf({ ...old, components: null })[0].amount).toBe(30_000);
  });

  it('fills the old columns from components, extras into Other', () => {
    const comps = [...splitGross(60_000, A), { key: 'fuel', name: 'Fuel', amount: 4_000 }];
    const l = legacyColumns(comps);
    expect(l.basicSalary).toBe(40_002);
    expect(l.otherAllowance).toBe(4_000);
    expect(l.petrolAllowance).toBe(0);
  });

  it('pays a full month of custom components on the payslip, by name', () => {
    const comps = [...splitGross(60_000, A), { key: 'fuel', name: 'Fuel', amount: 4_000 }];
    const r = computePayslip({ ...base, structures: [row(1, '2025-01-01', comps)] });
    const a = r.lines.filter((l) => l.section === 'A');
    expect(a.map((l) => [l.component, l.amount])).toEqual([
      ['Basic', 40_002],
      ['House rent', 16_002],
      ['Medical', 3_996],
      ['Fuel', 4_000],
    ]);
    expect(r.grossA).toBe(64_000);
  });

  it('a mid-month change from an old row to a component row still reconciles', () => {
    const old: EngineStructure = {
      id: 1,
      effectiveFrom: '2025-01-01',
      basicSalary: 30_000,
      houseRent: 15_000,
      medicalAllowance: 5_000,
      petrolAllowance: 0,
      otherAllowance: 0,
      grossSalary: 50_000,
      pfApplicable: true,
      eobiApplicable: false,
      whtApplicable: false,
    };
    const r = computePayslip({ ...base, structures: [old, row(2, '2026-07-16', splitGross(62_000, A), { pfApplicable: true })] });
    const a = r.lines.filter((l) => l.section === 'A');
    expect(a.reduce((n, l) => n + l.amount, 0)).toBe(r.grossA);
    expect(a.map((l) => l.component)).toEqual(['Basic', 'House rent', 'Medical']);
    // PF is on the earned Basic
    const basic = a.find((l) => l.component === 'Basic')!.amount;
    const pf = r.lines.find((l) => l.component === 'Provident fund')!.amount;
    expect(pf).toBe(Math.round((basic * DEFAULT_SETTINGS.payroll.pfPercentOfBasic) / 100));
  });
});
