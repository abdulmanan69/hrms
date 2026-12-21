import { deflateRawSync } from 'node:zlib';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { photoCandidates, squarePhoto } from './docPhotos.js';
import { fieldsFrom } from './docFields.js';
import { readDocx, wordText } from './docx.js';

/** A zip with the given files, deflated, as Word writes one. */
function zip(files: Record<string, Buffer | string>): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const packed = deflateRawSync(raw);
    const n = Buffer.from(name, 'utf8');
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(8, 8);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(raw.length, 22);
    head.writeUInt16LE(n.length, 26);
    local.push(head, n, packed);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(8, 10);
    dir.writeUInt32LE(packed.length, 20);
    dir.writeUInt32LE(raw.length, 24);
    dir.writeUInt16LE(n.length, 28);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, n);
    offset += 30 + n.length + packed.length;
  }
  const dirBytes = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dirBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, dirBytes, end]);
}

const p = (...runs: string[]) => `<w:p><w:pPr><w:jc w:val="left"/></w:pPr>${runs.map((r) => `<w:r><w:t xml:space="preserve">${r}</w:t></w:r>`).join('')}</w:p>`;
const body = (inner: string) => `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${inner}</w:body></w:document>`;

const picture = (w: number, h: number) =>
  sharp({ create: { width: w, height: h, channels: 3, background: '#888888' } })
    .composite([{ input: { create: { width: Math.round(w / 2), height: Math.round(h / 2), channels: 3, background: '#f0c8a0' } } }])
    .png()
    .toBuffer();

describe('wordText', () => {
  it('gives a line per paragraph and keeps a tab as a column gap', () => {
    const xml = body(`${p('Sara ', 'Ahmed')}<w:p><w:r><w:t>Phone</w:t><w:tab/><w:t>0300 1234567</w:t></w:r></w:p>${p('Tom &amp; Co &#8211; Lahore')}`);
    expect(wordText(xml)).toBe('Sara Ahmed\nPhone    0300 1234567\nTom & Co – Lahore');
  });

  it('puts the cells of a table row on one line', () => {
    const cell = (t: string) => `<w:tc>${p(t)}</w:tc>`;
    const xml = body(`<w:tbl><w:tr>${cell('Name')}${cell('Bilal Hussain')}</w:tr><w:tr>${cell('City')}${cell('Multan')}</w:tr></w:tbl>`);
    expect(wordText(xml)).toBe('Name    Bilal Hussain\nCity    Multan');
  });

  it('reads the text of a text box once, not its fallback copy too', () => {
    const xml = body(`<w:p><mc:AlternateContent><mc:Choice><w:txbxContent>${p('In the box')}</w:txbxContent></mc:Choice><mc:Fallback><w:txbxContent>${p('In the box')}</w:txbxContent></mc:Fallback></mc:AlternateContent></w:p>`);
    expect(wordText(xml)).toBe('In the box');
  });
});

describe('readDocx', () => {
  it('reads a resume: header, body and the pictures in it', async () => {
    const photo = await picture(300, 380);
    const file = zip({
      '[Content_Types].xml': '<Types/>',
      'word/header1.xml': body(p('SARA AHMED')),
      'word/document.xml': body(
        [p('Email: sara.ahmed@example.com'), p('Phone: 0300-1234567'), p('Address: House 12, Street 4, Gulberg III, Lahore'), p('Date of Birth: 14 March 1998'), p('Gender: Female')].join(''),
      ),
      'word/media/image1.png': photo,
      'word/media/image2.emf': Buffer.from('not a picture'),
    });
    const doc = readDocx(file);
    expect(doc.text.split('\n')[0]).toBe('SARA AHMED');
    expect(doc.images).toHaveLength(1);
    expect(doc.images[0].equals(photo)).toBe(true);
    const fields = fieldsFrom(doc.text, 'resume', '2026-12-22');
    expect(fields).toMatchObject({ firstName: 'Sara', lastName: 'Ahmed', email: 'sara.ahmed@example.com', dateOfBirth: '1998-03-14', gender: 'female', city: 'Lahore' });
    expect(fields.phone).toContain('3001234567');
  });

  it('refuses a file that is not a Word document', () => {
    expect(() => readDocx(Buffer.from('PK\x03\x04 just some bytes that are no zip at all'))).toThrow('The Word file could not be read');
    expect(() => readDocx(zip({ 'other.txt': 'hello' }))).toThrow('The Word file could not be read');
  });

  it('refuses a part that unpacks to more than it says', () => {
    const file = zip({ 'word/document.xml': body(p('x'.repeat(5000))) });
    // the size on record says 10 bytes
    const at = file.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    file.writeUInt32LE(10, at + 24);
    expect(() => readDocx(file)).toThrow('The Word file could not be read');
  });
});

describe('photoCandidates', () => {
  it('offers a portrait and leaves out a banner, an icon, a flat block and a repeat', async () => {
    const portrait = await picture(300, 380);
    const banner = await picture(700, 150);
    const icon = await picture(40, 40);
    const flat = await sharp({ create: { width: 300, height: 300, channels: 3, background: '#336699' } }).png().toBuffer();
    const offered = await photoCandidates([banner, icon, flat, portrait, portrait, Buffer.from('broken')]);
    expect(offered).toHaveLength(1);
    expect(offered[0].startsWith('data:image/jpeg;base64,')).toBe(true);
  });

  it('keeps a photo square', async () => {
    const meta = await sharp(await squarePhoto(await picture(300, 380))).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([512, 512, 'jpeg']);
  });
});
