/**
 * Pick lists: the values HR chooses from in forms (candidate source, reject
 * reason, bank, ...). One company setting `lists` holds them all.
 *
 * The lists are a convenience for the people typing: the fields themselves
 * stay free text, so values typed before a list existed (or picked as
 * "Other") keep displaying and saving as they are.
 */
import type { Permission } from '../auth/permissions.js';
import { ValidationError } from '../lib/errors.js';

export const LIST_NAMES = [
  'candidateSources',
  'rejectReasons',
  'deactivationReasons',
  'banks',
  'saleVoidReasons',
  'attendanceNotes',
  'loanPurposes',
  'cities',
  'provinces',
] as const;

export type ListName = (typeof LIST_NAMES)[number];
export type ListSettings = Record<ListName, string[]>;

export const LIST_MAX_ITEMS = 200;
export const LIST_MAX_LENGTH = 80;

export const DEFAULT_LISTS: ListSettings = {
  candidateSources: [
    'Indeed',
    'LinkedIn',
    'Rozee.pk',
    'Facebook',
    'Instagram',
    'WhatsApp',
    'Referral',
    'Walk-in',
    'Company website',
    'Job fair',
    'Recruitment agency',
  ],
  rejectReasons: [
    'Not enough experience',
    'Poor communication / English',
    'Failed assessment',
    'Salary expectation too high',
    'Did not show up for interview',
    'Not available for the shift timing',
    'Position filled',
    'Withdrew application',
  ],
  deactivationReasons: [
    'Resigned',
    'Terminated',
    'Absconded',
    'Contract ended',
    'Did not complete probation',
    'Retired',
    'Moved to a sister company',
    'Deceased',
  ],
  banks: [
    'Allied Bank',
    'Askari Bank',
    'Bank Alfalah',
    'Bank Al Habib',
    'BankIslami',
    'Bank of Khyber',
    'Bank of Punjab',
    'Dubai Islamic Bank Pakistan',
    'Faysal Bank',
    'First Women Bank',
    'Habib Bank (HBL)',
    'Habib Metropolitan Bank',
    'JS Bank',
    'MCB Bank',
    'MCB Islamic Bank',
    'Meezan Bank',
    'National Bank of Pakistan',
    'Samba Bank',
    'Silkbank',
    'Sindh Bank',
    'Soneri Bank',
    'Standard Chartered Pakistan',
    'Summit Bank',
    'United Bank (UBL)',
    'Al Baraka Bank',
    'JazzCash',
    'Easypaisa',
    'SadaPay',
    'NayaPay',
  ],
  saleVoidReasons: ['Cancelled by the customer', 'Chargeback', 'Duplicate entry', 'Wrong agent credited', 'Test sale', 'Rejected by compliance'],
  attendanceNotes: ['Field visit', 'Dialer outage', 'Training', 'Work from home', 'Official meeting', 'Medical', 'Short leave approved'],
  loanPurposes: ['Salary advance', 'Medical', 'Family emergency', 'Education', 'Marriage', 'House rent'],
  cities: [
    'Lahore',
    'Karachi',
    'Islamabad',
    'Rawalpindi',
    'Faisalabad',
    'Multan',
    'Gujranwala',
    'Sialkot',
    'Peshawar',
    'Quetta',
    'Hyderabad',
    'Bahawalpur',
    'Sargodha',
    'Sheikhupura',
    'Kasur',
    'Okara',
    'Sahiwal',
    'Gujrat',
    'Abbottabad',
  ],
  provinces: ['Punjab', 'Sindh', 'Khyber Pakhtunkhwa', 'Balochistan', 'Islamabad Capital Territory', 'Azad Jammu and Kashmir', 'Gilgit-Baltistan'],
};

/**
 * Besides settings.manage, the people running the module a list feeds may
 * add a value to it straight from the form ("Save to the list").
 */
export const LIST_MANAGERS: Record<ListName, Permission> = {
  candidateSources: 'recruitment.manage',
  rejectReasons: 'recruitment.manage',
  deactivationReasons: 'employees.manage',
  banks: 'employees.manage',
  saleVoidReasons: 'sales.manage',
  attendanceNotes: 'attendance.manage',
  loanPurposes: 'payroll.manage',
  cities: 'employees.manage',
  provinces: 'employees.manage',
};

export function isListName(v: string): v is ListName {
  return (LIST_NAMES as readonly string[]).includes(v);
}

/** One value: trimmed, inner whitespace collapsed, 1 to 80 characters. */
export function cleanListValue(raw: unknown): string {
  if (typeof raw !== 'string') throw new ValidationError('A list value is text');
  const v = raw.trim().replace(/\s+/g, ' ');
  if (!v) throw new ValidationError('A list value cannot be empty');
  if (v.length > LIST_MAX_LENGTH) throw new ValidationError(`Keep list values to ${LIST_MAX_LENGTH} characters: "${v.slice(0, 30)}…"`);
  return v;
}

/**
 * A whole list as saved: values trimmed, blanks dropped, repeats (ignoring
 * case) dropped keeping the first, order kept. At most 200 values.
 */
export function cleanList(raw: unknown): string[] {
  if (!Array.isArray(raw)) throw new ValidationError('A list is an array of text values');
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item === 'string' && item.trim() === '') continue;
    const v = cleanListValue(item);
    const key = v.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  if (out.length > LIST_MAX_ITEMS) throw new ValidationError(`A list holds at most ${LIST_MAX_ITEMS} values`);
  return out;
}

/** Validates the lists sent in a save; names not given are left out. */
export function cleanLists(raw: unknown): Partial<ListSettings> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ValidationError('Send the lists as { name: [values] }');
  const out: Partial<ListSettings> = {};
  for (const [name, values] of Object.entries(raw as Record<string, unknown>)) {
    if (!isListName(name)) throw new ValidationError(`Unknown list: ${name}`);
    out[name] = cleanList(values);
  }
  return out;
}

/** True when `value` is already in `list`, ignoring case and spacing. */
export function listHas(list: string[], value: string): boolean {
  const key = value.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
  return list.some((v) => v.toLocaleLowerCase() === key);
}
