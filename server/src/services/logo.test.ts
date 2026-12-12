import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { normalizeLogo } from './logo.js';
import { renderOfferLetter } from './offerLetterPdf.js';

const image = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: 40, g: 60, b: 160 } } })
    .jpeg()
    .toBuffer();

describe('company logo', () => {
  it('turns an upload into a PNG that fits the box', async () => {
    const png = await normalizeLogo(await image(2000, 1000), 'image/jpeg');
    const meta = await sharp(png).metadata();
    expect(meta.format).toBe('png');
    expect(meta.width).toBeLessThanOrEqual(600);
    expect(meta.height).toBeLessThanOrEqual(240);
  });

  it('refuses what is not an image', async () => {
    await expect(normalizeLogo(Buffer.from('%PDF-1.4'), 'application/pdf')).rejects.toThrow(/PNG, JPG or WebP/);
    await expect(normalizeLogo(Buffer.from('not an image'), 'image/png')).rejects.toThrow(/could not be read/);
  });

  it('is drawn on the offer letter', async () => {
    const signature = await sharp({ create: { width: 300, height: 120, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .png()
      .toBuffer();
    const data = {
      company: 'Vertix',
      candidateName: 'Ali Raza',
      position: 'Agent',
      amount: 45000,
      joiningDate: null,
      terms: 'Terms.',
      offeredBy: null,
      offeredOn: '2026-12-12',
      signedName: 'Ali Raza',
      signature,
      signedAt: '12 Dec 2026, 15:04',
      signedIp: null,
      reference: 'C-00012-34',
    };
    const logo = await normalizeLogo(await sharp({ create: { width: 400, height: 200, channels: 3, background: { r: 200, g: 30, b: 30 } } }).png().toBuffer(), 'image/png');
    const plain = await renderOfferLetter(data);
    const branded = await renderOfferLetter({ ...data, logo });
    expect(branded.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(branded.length).toBeGreaterThan(plain.length);
  });
});
