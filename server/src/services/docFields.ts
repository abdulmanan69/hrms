/**
 * What a person's documents say about them: the fields HR would otherwise
 * type from a CNIC or a resume, picked out of the text the document reader
 * gives (services/docReader.ts). Pure: no database, no reader.
 *
 * Nothing here is trusted as it stands: every value is shown to HR beside
 * what is on record, and HR decides what is saved.
 */

export type DocField = 'firstName' | 'lastName' | 'cnic' | 'dateOfBirth' | 'gender' | 'email' | 'phone';
export type DocFields = Partial<Record<DocField, string>>;

/** What kind of document the text came from; 'other' is read both ways. */
export type DocKind = 'cnic' | 'resume' | 'other';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = (n: number) => String(n).padStart(2, '0');

function isoOf(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** Every date written in the text, as 'YYYY-MM-DD', in the order found. Day comes before month, as in Pakistan. */
export function datesIn(text: string): string[] {
  const found: Array<{ at: number; iso: string }> = [];
  const add = (at: number, iso: string | null) => {
    if (iso) found.push({ at, iso });
  };
  // a reader often leaves a space after the separator: "14.03, 1996"
  for (const m of text.matchAll(/\b(\d{1,2})\s?[./,-]\s?(\d{1,2})\s?[./,-]\s?(\d{4})\b/g)) add(m.index, isoOf(+m[3], +m[2], +m[1]));
  for (const m of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) add(m.index, isoOf(+m[1], +m[2], +m[3]));
  for (const m of text.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?[\s-]+([A-Za-z]{3,9})\.?,?[\s-]+(\d{4})\b/g)) {
    add(m.index, isoOf(+m[3], MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1, +m[1]));
  }
  for (const m of text.matchAll(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/g)) {
    add(m.index, isoOf(+m[3], MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1, +m[2]));
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.iso);
}

/** A date someone old enough to work could have been born on. */
function birthLike(iso: string, today: string): boolean {
  const year = +iso.slice(0, 4);
  return year >= 1940 && iso <= `${+today.slice(0, 4) - 14}${today.slice(4)}`;
}

/** Urdu and Arabic digits as 0-9, so a number reads the same in either script. */
export function asciiDigits(text: string): string {
  return text.replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) & 0xf));
}

/**
 * '35202-1234567-1' from 13 digits written with or without dashes or spaces.
 * On an Urdu card the line runs right to left and a reader gives the three
 * groups back to front ('1-1234567-35202'): that is the same number.
 */
export function cnicIn(text: string): string | undefined {
  const t = asciiDigits(text);
  const m = /(?<!\d)(\d{5})\s?[-–]?\s?(\d{7})\s?[-–]?\s?(\d)(?!\d)/.exec(t);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  const r = /(?<![\d-])(\d)\s?[.,]?\s?[-–]\s?(\d{7})\s?[-–]\s?(\d{5})(?!\d)/.exec(t);
  return r ? `${r[3]}-${r[2]}-${r[1]}` : undefined;
}

/** A Pakistani mobile number as '03001234567'. */
export function phoneIn(text: string): string | undefined {
  const m = /(?<!\d)(?:\+\s?92|0092|92|0)[\s-]?(3\d{2})[\s-]?(\d{3})[\s-]?(\d{4})(?!\d)/.exec(text);
  return m ? `0${m[1]}${m[2]}${m[3]}` : undefined;
}

export function emailIn(text: string): string | undefined {
  return /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/.exec(text)?.[0].toLowerCase();
}

const WORD = /^[A-Za-z][A-Za-z.'-]*$/;

/** 'Sample Person Khan' → first 'Sample', last 'Person Khan'. Undefined when it does not read as a name. */
export function splitName(line: string): { firstName: string; lastName: string } | undefined {
  const words = line.replace(/\s+/g, ' ').trim().split(' ');
  if (words.length < 2 || words.length > 5 || !words.every((w) => WORD.test(w))) return undefined;
  const cased = words.map((w) => (w === w.toUpperCase() ? w[0] + w.slice(1).toLowerCase() : w));
  return { firstName: cased[0], lastName: cased.slice(1).join(' ') };
}

/** The value under a label on a card: the label is on one line, the value below it, in the same column. */
function under(lines: string[], label: RegExp): string | undefined {
  for (let i = 0; i < lines.length - 1; i++) {
    const m = label.exec(lines[i]);
    if (!m) continue;
    for (let k = i + 1; k < Math.min(i + 3, lines.length); k++) {
      if (!lines[k].trim()) continue;
      // labels side by side have their values side by side: take the one that starts near this label
      const cells = [...lines[k].matchAll(/\S+(?: \S+)*/g)];
      const near = cells.filter((c) => Math.abs(c.index - m.index) <= 6);
      return (near[0] ?? (m.index < 6 ? cells[0] : undefined))?.[0];
    }
  }
  return undefined;
}

function fromCnic(text: string, today: string): DocFields {
  const lines = text.split(/\r?\n/);
  const out: DocFields = {};
  const cnic = cnicIn(text);
  if (cnic) out.cnic = cnic;
  // the card carries three dates: birth, issue and expiry. Birth is the earliest
  const births = datesIn(text).filter((d) => birthLike(d, today)).sort();
  if (births.length) out.dateOfBirth = births[0];
  const g = under(lines, /\bgender\b/i)?.trim().toUpperCase();
  if (g === 'M' || g === 'MALE') out.gender = 'male';
  else if (g === 'F' || g === 'FEMALE') out.gender = 'female';
  else if (g === 'X') out.gender = 'other';
  const name = under(lines, /^\s*name\b/i);
  const split = name ? splitName(name) : undefined;
  if (split) Object.assign(out, split);
  return out;
}

function fromResume(text: string, today: string): DocFields {
  const out: DocFields = {};
  const email = emailIn(text);
  if (email) out.email = email;
  const phone = phoneIn(text);
  if (phone) out.phone = phone;
  const cnic = cnicIn(text);
  if (cnic) out.cnic = cnic;
  const born = /\b(?:date\s+of\s+birth|d\.?\s?o\.?\s?b\.?|born(?:\s+on)?)\b\s*[:\-–]?\s*([^\n]{0,40})/i.exec(text);
  const dob = born ? datesIn(born[1]).find((d) => birthLike(d, today)) : undefined;
  if (dob) out.dateOfBirth = dob;
  // the name heads a resume: the first line that reads as one
  for (const line of text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 4)) {
    if (/resume|curriculum|vitae|\bcv\b|profile|@|\d/i.test(line)) continue;
    const split = splitName(line);
    if (split) {
      Object.assign(out, split);
      break;
    }
  }
  return out;
}

/** An English card by its words; an Urdu one by Urdu writing around a CNIC number. */
const looksLikeCnic = (text: string) =>
  /identity\s+(card|number)|national\s+identity|date\s+of\s+expiry/i.test(text) || (/[\u0600-\u06FF]/.test(text) && !!cnicIn(text) && !emailIn(text));

/** The fields one document's text gives. `today` is 'YYYY-MM-DD'. */
export function fieldsFrom(text: string, kind: DocKind, today: string): DocFields {
  const t = asciiDigits(text);
  // a file put under "CNIC" is not always one: a resume filed there is read as a resume
  if (looksLikeCnic(t) || (kind === 'cnic' && !emailIn(t))) return fromCnic(t, today);
  return fromResume(t, today);
}

/**
 * One answer from several documents. The identity card decides who the
 * person is (name, CNIC, birth, gender); a resume gives how to reach them.
 * `from` says which document each value came from.
 */
export function mergeFields(docs: Array<{ kind: DocKind; label: string; fields: DocFields }>): Partial<Record<DocField, { value: string; from: string }>> {
  const out: Partial<Record<DocField, { value: string; from: string }>> = {};
  const order = [...docs].sort((a, b) => Number(b.kind === 'cnic') - Number(a.kind === 'cnic'));
  for (const d of order) {
    for (const [k, v] of Object.entries(d.fields) as Array<[DocField, string]>) {
      if (v && !out[k]) out[k] = { value: v, from: d.label };
    }
  }
  return out;
}
