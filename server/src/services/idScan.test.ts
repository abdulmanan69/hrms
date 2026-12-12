import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { scanIdCard } from './idScan.js';

const photo = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: 120, g: 130, b: 125 } } })
    .jpeg()
    .toBuffer();

describe('scanIdCard', () => {
  it('gives a JPEG no larger than the scan size', async () => {
    const out = await scanIdCard(await photo(4000, 2600), 'image/jpeg', 'front');
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe('jpeg');
    expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBeLessThanOrEqual(2400);
  });

  it('refuses a photo too small to read and a file that is not a photo', async () => {
    await expect(scanIdCard(await photo(300, 200), 'image/jpeg', 'back')).rejects.toThrow(/too small/);
    await expect(scanIdCard(Buffer.from('%PDF-1.4 not a photo'), 'application/pdf', 'front')).rejects.toThrow(/must be a photo/);
  });
});
