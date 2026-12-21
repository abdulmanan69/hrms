/**
 * Reads a Word file (.docx) without any outside program: a .docx is a zip of
 * XML. The text comes from the document body and its headers (a resume often
 * keeps the name and phone in the header), laid out a line per paragraph and
 * a line per table row, with columns set apart by spaces the way the reader
 * gives a PDF. The pictures placed in the file come back as they are.
 *
 * The zip is read by hand so no dependency is added; sizes are capped, so a
 * small file that unpacks to something huge is refused.
 */
import { inflateRawSync } from 'node:zlib';
import { ValidationError } from '../lib/errors.js';

const MAX_ENTRIES = 2000;
const MAX_XML = 20 * 1024 * 1024;
const MAX_IMAGE = 15 * 1024 * 1024;
const MAX_IMAGES = 12;
const PICTURE = /\.(jpe?g|png|webp|gif|bmp|tiff?)$/i;

interface Entry {
  name: string;
  method: number;
  packed: number;
  size: number;
  offset: number;
}

const unreadable = () => new ValidationError('The Word file could not be read');

/** The files inside a zip, from its central directory. */
function entries(zip: Buffer): Entry[] {
  // the end record sits in the last 64 KB (it may be followed by a comment)
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw unreadable();
  const total = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  if (total > MAX_ENTRIES) throw unreadable();
  const out: Entry[] = [];
  for (let n = 0; n < total; n++) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== 0x02014b50) throw unreadable();
    const nameLen = zip.readUInt16LE(at + 28);
    out.push({
      method: zip.readUInt16LE(at + 10),
      packed: zip.readUInt32LE(at + 20),
      size: zip.readUInt32LE(at + 24),
      offset: zip.readUInt32LE(at + 42),
      name: zip.subarray(at + 46, at + 46 + nameLen).toString('utf8'),
    });
    at += 46 + nameLen + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return out;
}

/** One file out of the zip; null when it is larger than `limit` or damaged. */
function unpack(zip: Buffer, e: Entry, limit: number): Buffer | null {
  if (e.size > limit || e.offset + 30 > zip.length || zip.readUInt32LE(e.offset) !== 0x04034b50) return null;
  const start = e.offset + 30 + zip.readUInt16LE(e.offset + 26) + zip.readUInt16LE(e.offset + 28);
  const packed = zip.subarray(start, start + e.packed);
  if (e.method === 0) return packed;
  if (e.method !== 8) return null;
  try {
    // never more than the size on record: a part that lies about its size is refused
    return inflateRawSync(packed, { maxOutputLength: Math.max(e.size, 1) });
  } catch {
    return null;
  }
}

const ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, code: string) => {
    if (code[0] !== '#') return ENTITY[code.toLowerCase()] ?? all;
    const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
    return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
  });

/** The text of one WordprocessingML part: a line per paragraph, a line per table row with cells spaced apart. */
export function wordText(xml: string): string {
  // a drawing is stored twice, once as a fallback for old readers: keep one
  const body = xml.replace(/<mc:Fallback[\s>][\s\S]*?<\/mc:Fallback>/g, '');
  const token = /<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:(tab|br|cr)(?:\s[^>]*)?\/>|<\/w:(p|tc|tr)>/g;
  let out = '';
  for (let m = token.exec(body); m; m = token.exec(body)) {
    if (m[1] !== undefined) out += decode(m[1]);
    else if (m[2] === 'tab') out += '    ';
    else if (m[2]) out += '\n';
    else if (m[3] === 'p') out += '\n';
    // a cell ends: what follows stays on the row, set apart like a column
    else if (m[3] === 'tc') out = `${out.replace(/\n+$/, '')}    `;
    else out = `${out.trimEnd()}\n`;
  }
  return out
    .split('\n')
    .map((l) => l.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const byNumber = (a: Entry, b: Entry) => a.name.localeCompare(b.name, 'en', { numeric: true });

/** The text and the pictures of a .docx file. */
export function readDocx(bytes: Buffer): { text: string; images: Buffer[] } {
  let list: Entry[];
  try {
    list = entries(bytes);
  } catch (err) {
    if (err instanceof ValidationError) throw err;
    throw unreadable();
  }
  const main = list.find((e) => e.name === 'word/document.xml');
  const xml = main && unpack(bytes, main, MAX_XML);
  if (!xml) throw unreadable();
  const parts = [
    ...list.filter((e) => /^word\/header\d*\.xml$/.test(e.name)).sort(byNumber),
    main!,
    ...list.filter((e) => /^word\/footer\d*\.xml$/.test(e.name)).sort(byNumber),
  ];
  const seen = new Set<string>();
  const text = parts
    .map((e) => (e === main ? xml : unpack(bytes, e, MAX_XML)))
    .map((b) => (b ? wordText(b.toString('utf8')) : ''))
    // the same header is often stored once for the first page and once for the rest
    .filter((t) => t && !seen.has(t) && seen.add(t))
    .join('\n');
  const images = list
    .filter((e) => /^word\/media\//.test(e.name) && PICTURE.test(e.name))
    .sort(byNumber)
    .slice(0, MAX_IMAGES)
    .map((e) => unpack(bytes, e, MAX_IMAGE))
    .filter((b): b is Buffer => !!b && b.length > 0);
  return { text, images };
}
