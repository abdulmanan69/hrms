/**
 * Salary components: what section A (gross) is made of, and the named
 * earnings (B) and deductions (C) HR picks from on a payslip.
 *
 * Section A is a list of components, each a percentage of the gross. HR types
 * only the gross; it is split by these percentages, every component except
 * Basic rounded to the rupee and Basic taking the remainder, so the parts
 * always add up to the gross exactly. Basic is always present: Provident Fund
 * is a percentage of it.
 *
 * Salary rows saved before components existed keep their fixed columns
 * (Basic, House rent, Medical, Petrol, Other) and pay exactly as before.
 */

export interface AComponent {
  /** stable id, e.g. 'basic', 'house_rent' */
  key: string;
  name: string;
  /** percentage of gross, 0–100; all of section A adds up to 100 */
  percent: number;
}

/** A named earning or deduction HR picks from; amount = the usual amount, prefilled. */
export interface CatalogItem {
  name: string;
  amount: number | null;
}

export interface SalaryComponentSettings {
  sectionA: AComponent[];
  additions: CatalogItem[];
  deductions: CatalogItem[];
}

/** One component on a salary row: what this person is paid of it per month. */
export interface StructureComponent {
  key: string;
  name: string;
  amount: number;
}

export const BASIC_KEY = 'basic';

export const DEFAULT_SALARY_COMPONENTS: SalaryComponentSettings = {
  // House rent 30% and Medical 10% of the gross; Basic is what is left (60%)
  sectionA: [
    { key: BASIC_KEY, name: 'Basic', percent: 60 },
    { key: 'house_rent', name: 'House rent', percent: 30 },
    { key: 'medical', name: 'Medical', percent: 10 },
  ],
  additions: [
    { name: 'Overtime', amount: null },
    { name: 'Bonus', amount: null },
    { name: 'Night shift allowance', amount: null },
    { name: 'Attendance bonus', amount: null },
    { name: 'Arrears', amount: null },
    { name: 'Eid bonus', amount: null },
  ],
  deductions: [
    { name: 'Late fine', amount: null },
    { name: 'Absence deduction', amount: null },
    { name: 'Mobile bill', amount: null },
    { name: 'Damage recovery', amount: null },
    { name: 'Fine', amount: null },
  ],
};

/** 'House rent' → 'house_rent' */
export function keyOf(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40) || 'component'
  );
}

/** Split a gross by the section A percentages. Basic takes the rounding remainder. */
export function splitGross(gross: number, sectionA: AComponent[]): StructureComponent[] {
  const parts = sectionA.map((c) => ({ key: c.key, name: c.name, amount: c.key === BASIC_KEY ? 0 : Math.round((gross * c.percent) / 100) }));
  const basic = parts.find((p) => p.key === BASIC_KEY);
  const others = parts.filter((p) => p.key !== BASIC_KEY).reduce((n, p) => n + p.amount, 0);
  if (basic) basic.amount = gross - others;
  return parts;
}

const LEGACY: Array<{ key: string; name: string; col: 'basicSalary' | 'houseRent' | 'medicalAllowance' | 'petrolAllowance' | 'otherAllowance' }> = [
  { key: BASIC_KEY, name: 'Basic', col: 'basicSalary' },
  { key: 'house_rent', name: 'House rent', col: 'houseRent' },
  { key: 'medical', name: 'Medical', col: 'medicalAllowance' },
  { key: 'petrol', name: 'Petrol', col: 'petrolAllowance' },
  { key: 'other', name: 'Other', col: 'otherAllowance' },
];

export interface LegacyColumns {
  basicSalary: number;
  houseRent: number;
  medicalAllowance: number;
  petrolAllowance: number;
  otherAllowance: number;
}

/** A salary row's components: its own list, or the five fixed columns of an older row. */
export function componentsOf(s: LegacyColumns & { components?: StructureComponent[] | null }): StructureComponent[] {
  if (s.components && s.components.length) return s.components;
  return LEGACY.map((l) => ({ key: l.key, name: l.name, amount: s[l.col] }));
}

/**
 * The fixed columns for a row saved with components, so older readers (exports,
 * reports) still see Basic and a total: known components fill their column,
 * everything else is summed into Other.
 */
export function legacyColumns(comps: StructureComponent[]): LegacyColumns {
  const out: LegacyColumns = { basicSalary: 0, houseRent: 0, medicalAllowance: 0, petrolAllowance: 0, otherAllowance: 0 };
  for (const c of comps) {
    const l = LEGACY.find((x) => x.key === c.key && x.key !== 'other');
    if (l) out[l.col] += c.amount;
    else out.otherAllowance += c.amount;
  }
  return out;
}

/** What is wrong with a section A setup, in words; empty = fine. */
export function sectionAProblems(sectionA: AComponent[]): string[] {
  const out: string[] = [];
  if (!sectionA.some((c) => c.key === BASIC_KEY)) out.push('Basic must stay in the list: Provident Fund is worked out from it');
  const total = Math.round(sectionA.reduce((n, c) => n + c.percent, 0) * 100) / 100;
  if (Math.abs(total - 100) > 0.011) out.push(`The percentages add up to ${total}%; they must add up to 100%`);
  const names = new Set<string>();
  for (const c of sectionA) {
    const n = c.name.trim().toLowerCase();
    if (names.has(n)) out.push(`"${c.name}" is in the list twice`);
    names.add(n);
  }
  const keys = new Set(sectionA.map((c) => c.key));
  if (keys.size !== sectionA.length) out.push('Two components have the same id');
  return out;
}
