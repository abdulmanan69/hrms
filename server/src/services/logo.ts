/**
 * The company's logo: shown on the pages a candidate opens (the application
 * form and the offer) and printed at the top of the signed offer letter.
 *
 * Whatever is uploaded is turned into one small PNG (PDFKit draws PNG and
 * JPEG only) and kept in the company's settings as base64, so reading it is
 * one settings read and it is never served as a file of its own.
 */
import sharp from 'sharp';
import type { DbOrTx } from '../db/client.js';
import { ValidationError } from '../lib/errors.js';
import { getSetting } from './settings.js';

const TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_BYTES = 2 * 1024 * 1024;
/** large enough to stay sharp on a phone and on paper, small enough to travel with every page */
const MAX_W = 600;
const MAX_H = 240;

/** The uploaded image as a PNG that fits the box, with the empty border around it cut away. */
export async function normalizeLogo(input: Buffer, mimeType: string): Promise<Buffer> {
  if (!TYPES.has(mimeType)) throw new ValidationError('Upload the logo as a PNG, JPG or WebP image');
  if (input.length === 0) throw new ValidationError('The file is empty');
  if (input.length > MAX_BYTES) throw new ValidationError('The logo is larger than 2 MB. Use a smaller image');
  try {
    let img = sharp(input, { failOn: 'error', limitInputPixels: 30_000_000 }).rotate();
    try {
      img = sharp(await img.trim().toBuffer());
    } catch {
      // an image that is one flat colour has nothing to trim to: keep it whole
    }
    return await img.resize({ width: MAX_W, height: MAX_H, fit: 'inside', withoutEnlargement: true }).png({ compressionLevel: 9 }).toBuffer();
  } catch (err) {
    if (err instanceof ValidationError) throw err;
    throw new ValidationError('This image could not be read. Try a PNG or JPG file');
  }
}

/** The logo as PNG bytes, or null when the company has none. */
export async function logoPng(tx: DbOrTx): Promise<Buffer | null> {
  const { png } = await getSetting(tx, 'logo');
  return png ? Buffer.from(png, 'base64') : null;
}

/** The logo as a data URL an <img> can show, or null. */
export async function logoDataUrl(tx: DbOrTx): Promise<string | null> {
  const { png } = await getSetting(tx, 'logo');
  return png ? `data:image/png;base64,${png}` : null;
}
