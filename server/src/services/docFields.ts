/**
 * What a person's documents say about them: the fields HR would otherwise
 * type from a CNIC or a resume, picked out of the text the document reader
 * gives (services/docReader.ts). Pure: no database, no reader.
 *
 * Nothing here is trusted as it stands: every value is shown to HR beside
 * what is on record, and HR decides what is saved.
 */

export type DocField = 'firstName' | 'lastName' | 'cnic' | 'dateOfBirth' | 'gender' | 'email' | 'phone' | 'address1' | 'city' | 'postalCode';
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
  // '+92 300 1234567', '(+92) 3001234567', '0300-1234567', '0300 123 4567', '923001234567'
  const m = /(?<!\d)(?:\(?\+?\s?92\)?|0092|0)[\s-]*(3\d{2})[\s-]*(\d{3})[\s-]*(\d{4})(?!\d)/.exec(text);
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

/** Cities a Pakistani address ends in, to tell an address from other lines and to fill the city. */
const CITIES = [
  'Lahore', 'Karachi', 'Islamabad', 'Rawalpindi', 'Faisalabad', 'Multan', 'Peshawar', 'Quetta', 'Gujranwala', 'Sialkot', 'Hyderabad', 'Bahawalpur',
  'Sargodha', 'Sukkur', 'Larkana', 'Sheikhupura', 'Rahim Yar Khan', 'Jhang', 'Dera Ghazi Khan', 'Gujrat', 'Sahiwal', 'Wah Cantt', 'Mardan', 'Kasur',
  'Okara', 'Mingora', 'Nawabshah', 'Chiniot', 'Kotri', 'Hafizabad', 'Sadiqabad', 'Mirpur Khas', 'Burewala', 'Kohat', 'Khanewal', 'Dera Ismail Khan',
  'Turbat', 'Muzaffargarh', 'Abbottabad', 'Mandi Bahauddin', 'Shikarpur', 'Jacobabad', 'Jhelum', 'Khanpur', 'Khairpur', 'Khuzdar', 'Pakpattan',
  'Hub', 'Daska', 'Gojra', 'Dadu', 'Muridke', 'Bahawalnagar', 'Samundri', 'Tando Allahyar', 'Tando Adam', 'Jaranwala', 'Chishtian', 'Muzaffarabad',
  'Attock', 'Vehari', 'Kot Addu', 'Ferozewala', 'Chakwal', 'Gilgit', 'Kamoke', 'Mianwali', 'Layyah', 'Lodhran', 'Narowal', 'Toba Tek Singh',
  'Nankana Sahib', 'Bhakkar', 'Rajanpur', 'Swabi', 'Nowshera', 'Mansehra', 'Haripur', 'Taxila', 'Mirpur', 'Swat', 'Wazirabad', 'Pindi Bhattian',
];
const CITY_RE = new RegExp(`\\b(${CITIES.map((c) => c.replace(/ /g, '\\s+')).join('|')})\\b`, 'gi');
const PLACE_WORD = /\b(house|h\.?\s?no|street|st\.|road|rd\.?|block|phase|colony|town|chowk|mohall?ah?|sector|basti|village|chak|near|opp(?:osite)?|society|scheme|lane|gali|bazaar|cantt|tehsil|district|p\.?\s?o\.?\s?box|post\s+office|flat|apartment|plaza|floor)\b/i;
const NOT_A_NAME = /resume|curriculum|vitae|\bcv\b|profile|personal|details?|information|objectives?|summary|contact|address|experience|education|skills|about|reference|nationality|pakistan|@|\d/i;
const LABEL_START = /^(e-?mail|phone|mobile|contact|cell|whats\s?app|cnic|id|nic|date\s+of\s+birth|d\.?o\.?b|gender|sex|nationality|religion|marital|domicile|father|objective|education|experience|skills|languages?|linked\s?in|profile|about|summary)\b/i;

/** A page read with its columns side by side, as pieces in reading order: a line is cut where three or more spaces part two columns. */
function pieces(text: string): string[] {
  return text
    .split(/\r?\n/)
    .flatMap((l) => l.split(/\s{3,}|\t/))
    .map((s) => s.replace(/^[\s•▪◦·>❖\-–*|]+/, '').trim())
    .filter(Boolean);
}

const titled = (s: string) => s.replace(/\s+/g, ' ').replace(/\b([A-Za-z])([A-Za-z]*)/g, (_, a: string, b: string) => a.toUpperCase() + b.toLowerCase());

function cityIn(s: string): string | undefined {
  const all = [...s.matchAll(CITY_RE)];
  return all.length ? titled(all[all.length - 1][1]) : undefined;
}

/** The value after a label, on the label's own piece or, when that is bare, on the next one. */
function labelled(list: string[], label: RegExp): string | undefined {
  for (let i = 0; i < list.length; i++) {
    const m = label.exec(list[i]);
    if (!m || m.index > 2) continue;
    const rest = list[i].slice(m.index + m[0].length).replace(/^[\s:#\-–.]+/, '').trim();
    if (rest) return rest;
    const next = list[i + 1];
    if (next && !LABEL_START.test(next)) return next;
  }
  return undefined;
}

function genderIn(text: string, list: string[]): string | undefined {
  const said = /\b(?:gender|sex)\b\s*[:\-–]?\s*(male|female|m|f)\b/i.exec(text)?.[1].toLowerCase();
  if (said) return said[0] === 'm' ? 'male' : 'female';
  // a piece that is the word alone, or with a stray icon read before it
  for (const p of list) {
    const m = /^(?:\S{1,3}\s)?(male|female)$/i.exec(p);
    if (m) return m[1].toLowerCase();
  }
  if (/\b(?:d\/o|daughter\s+of|w\/o|wife\s+of)\b/i.test(text)) return 'female';
  if (/\b(?:s\/o|son\s+of)\b/i.test(text)) return 'male';
  return undefined;
}

function addressIn(list: string[]): { address1?: string; city?: string; postalCode?: string } {
  let address: string | undefined;
  const at = list.findIndex((p) => /^(?:(?:home|current|present|permanent|postal|residential|mailing)\s+)?address\b/i.test(p));
  if (at >= 0) {
    const own = list[at].replace(/^[A-Za-z ]*address\b[\s:#\-–.]*/i, '').trim();
    const parts = own ? [own] : [];
    // the lines under it that still belong to it: more of the place, or its parts by name (Tehsil, District)
    for (let k = at + 1; k < Math.min(at + 9, list.length) && parts.join(', ').length < 140; k++) {
      const p = list[k];
      if (LABEL_START.test(p) || /@/.test(p) || phoneIn(p)) break;
      const partName = /^(basti|village|mohall?ah?|post\s+office|p\.?o\.?|tehsil|district|city|street|house)\b\s*[:.]?$/i.exec(p);
      if (partName && list[k + 1]) {
        parts.push(`${titled(partName[1])} ${list[k + 1]}`);
        k++;
        continue;
      }
      if (parts.length === 0 || (own && /,\s*$/.test(parts[parts.length - 1])) || (!own && parts.length < 4 && (PLACE_WORD.test(p) || cityIn(p)))) parts.push(p);
      else break;
    }
    if (parts.length) address = parts.join(', ').replace(/,\s*,/g, ',');
  }
  if (!address) {
    // no label: a piece near the top that reads as a place
    const top = list.slice(0, 30);
    // a school or an employer is a place too, but not where the person lives
    const elsewhere = /\b(university|college|school|institute|academy|campus|company|pvt|ltd|limited|airport|hospital|bpo|solutions?|technologies)\b/i;
    const i = top.findIndex(
      (p) => p.length <= 120 && !/@/.test(p) && !LABEL_START.test(p) && !elsewhere.test(p) && !phoneIn(p) && ((p.includes(',') && (cityIn(p) || PLACE_WORD.test(p))) || (/\d/.test(p) && PLACE_WORD.test(p))),
    );
    if (i >= 0) {
      address = top[i];
      // the city may stand on its own line below, with another column's text read in between
      const below = address && !cityIn(address) ? top.slice(i + 1, i + 4).find((p) => p.length <= 25 && cityIn(p) && !elsewhere.test(p)) : undefined;
      if (below) address += `, ${below}`;
    }
  }
  if (!address) return {};
  address = address.replace(/\s*\((?:home|current|permanent)\)\s*$/i, '').replace(/[\s,.;]+$/, '').replace(/\s+/g, ' ');
  const out: { address1?: string; city?: string; postalCode?: string } = { address1: address };
  const city = cityIn(address);
  if (city) out.city = city;
  const postal = /(?<![\d-])(\d{5})(?![\d-])/.exec(address)?.[1];
  if (postal) out.postalCode = postal;
  return out;
}

function nameIn(list: string[]): { firstName: string; lastName: string } | undefined {
  const said = labelled(list, /^(?:full\s+)?name\b/i);
  const fromLabel = said ? splitName(said) : undefined;
  if (fromLabel) return fromLabel;
  // the name heads a resume: the first piece that reads as one
  const top = list.slice(0, 15);
  for (let i = 0; i < top.length; i++) {
    if (NOT_A_NAME.test(top[i]) || PLACE_WORD.test(top[i])) continue;
    const split = splitName(top[i]);
    if (!split) continue;
    // a long name set on two lines appears whole further down: take the whole one
    const start = top[i].replace(/\s+/g, ' ').toLowerCase();
    const whole = list.find((p) => p.length > top[i].length && p.replace(/\s+/g, ' ').toLowerCase().startsWith(`${start} `) && !NOT_A_NAME.test(p) && splitName(p));
    return whole ? splitName(whole) : split;
  }
  return undefined;
}

function fromResume(text: string, today: string): DocFields {
  const list = pieces(text);
  const out: DocFields = {};
  const name = nameIn(list);
  if (name) Object.assign(out, name);
  const cnic = cnicIn(text);
  if (cnic) out.cnic = cnic;
  const born = /\b(?:date\s+of\s+birth|d\.?\s?o\.?\s?b\.?|birth\s?date|born(?:\s+on)?)\b\s*[:\-–]?\s*([^\n]{0,40})/i.exec(text);
  // without a label: a piece that is a date and nothing else, on which the person could have been born
  const dob =
    (born ? datesIn(born[1]).find((d) => birthLike(d, today)) : undefined) ??
    list.filter((p) => p.length <= 20 && datesIn(p).length === 1 && /^[\w\s.,/-]+$/.test(p) && !/\d{4}\s*[-–]/.test(p)).map((p) => datesIn(p)[0]).find((d) => birthLike(d, today));
  if (dob) out.dateOfBirth = dob;
  const gender = genderIn(text, list);
  if (gender) out.gender = gender;
  const email = emailIn(text);
  if (email) out.email = email;
  const phone = phoneIn(text);
  if (phone) out.phone = phone;
  Object.assign(out, addressIn(list));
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
