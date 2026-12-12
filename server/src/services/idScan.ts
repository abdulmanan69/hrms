/**
 * Photos of an identity card sent by a candidate, cleaned up the way a
 * scanner would: turned upright, contrast stretched so a dim photo reads
 * like a lit one, lightly sharpened so the small print stays crisp, and saved
 * as a high-quality JPEG. The result is stored as it is, without the usual
 * second compression of uploads, so HR sees every detail.
 */
import sharp from 'sharp';
import { ValidationError } from '../lib/errors.js';
import { uploadProblem } from '../lib/uploads.js';

const TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
/** a card photographed smaller than this cannot be read */
const MIN_SHORT_SIDE = 480;
const MAX_SIDE = 2400;

export async function scanIdCard(input: Buffer, mimeType: string, side: string): Promise<Buffer> {
  if (!TYPES.has(mimeType) || uploadProblem(input, mimeType)) throw new ValidationError(`The ${side} of the CNIC must be a photo (JPG or PNG)`);
  try {
    const upright = await sharp(input, { failOn: 'error', limitInputPixels: 50_000_000 }).rotate().toBuffer({ resolveWithObject: true });
    if (Math.min(upright.info.width, upright.info.height) < MIN_SHORT_SIDE) {
      throw new ValidationError(`The photo of the ${side} of the CNIC is too small to read. Take it again, closer to the card`);
    }
    return await sharp(upright.data)
      .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .normalise()
      .sharpen({ sigma: 0.8 })
      .jpeg({ quality: 90, mozjpeg: true, chromaSubsampling: '4:4:4' })
      .toBuffer();
  } catch (err) {
    if (err instanceof ValidationError) throw err;
    throw new ValidationError(`The photo of the ${side} of the CNIC could not be read. Take it again`);
  }
}
