/**
 * The pictures inside a document that could be the person's photo, and the
 * shape a photo is kept in.
 *
 * Nothing here recognises a face. A picture is offered when its shape fits a
 * portrait (not a banner, a line or a small icon) and HR picks the right one,
 * so a logo may be offered too and is simply not picked.
 */
import { createHash } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import sharp from 'sharp';
import { config } from '../config.js';
import { ValidationError } from '../lib/errors.js';
import type { DbOrTx } from '../db/client.js';
import { storeBuffer, uploadMime, uploadProblem } from '../lib/uploads.js';
import { canRead, readDocument } from './docReader.js';

const MAX_PIXELS = 50_000_000;
/** shortest side a picture needs to be a usable photo */
const MIN_SIDE = 90;
/** width / height: a passport photo is about 0.78, a square crop 1 */
const MIN_RATIO = 0.55;
const MAX_RATIO = 1.3;
const MAX_OFFERED = 4;
const PREVIEW_SIDE = 480;
const PHOTO_SIDE = 512;

/** Up to four pictures that could be the person's photo, as JPEG data URLs, in the order they appear. */
export async function photoCandidates(images: Buffer[]): Promise<string[]> {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const bytes of images) {
    if (out.length >= MAX_OFFERED) break;
    const hash = createHash('sha1').update(bytes).digest('hex');
    if (seen.has(hash)) continue;
    seen.add(hash);
    try {
      const img = sharp(bytes, { limitInputPixels: MAX_PIXELS }).rotate();
      const meta = await img.metadata();
      const [w, h] = (meta.orientation ?? 1) >= 5 ? [meta.height ?? 0, meta.width ?? 0] : [meta.width ?? 0, meta.height ?? 0];
      if (Math.min(w, h) < MIN_SIDE || w / h < MIN_RATIO || w / h > MAX_RATIO) continue;
      // a flat block of one colour (a divider, a background) is not a photo
      const stats = await img.clone().resize(64, 64, { fit: 'inside' }).flatten({ background: '#ffffff' }).stats();
      if (stats.channels.every((c) => c.stdev < 8)) continue;
      const jpeg = await img
        .resize(PREVIEW_SIDE, PREVIEW_SIDE, { fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 85 })
        .toBuffer();
      out.push(`data:image/jpeg;base64,${jpeg.toString('base64')}`);
    } catch {
      // not a picture sharp can open (an EMF drawing saved as .png, a damaged file): skip it
    }
  }
  return out;
}

/** A photo as it is kept: square, 512 px, cropped around the part of the picture that stands out (the face, in a portrait). */
export async function squarePhoto(input: Buffer): Promise<Buffer> {
  try {
    return await sharp(input, { limitInputPixels: MAX_PIXELS })
      .rotate()
      .flatten({ background: '#ffffff' })
      .resize(PHOTO_SIDE, PHOTO_SIDE, { fit: 'cover', position: sharp.strategy.attention })
      .jpeg({ quality: 86, mozjpeg: true })
      .toBuffer();
  } catch {
    throw new ValidationError('This picture could not be read. Use a JPG or PNG photo');
  }
}

/** The picture sent with a request, checked and in the shape a photo is kept in. */
export async function uploadedPhoto(req: FastifyRequest): Promise<Buffer> {
  const file = await req.file();
  if (!file) throw new ValidationError('Attach a photo');
  const mime = uploadMime(file.filename, file.mimetype);
  if (!mime || !mime.startsWith('image/')) {
    file.file.resume();
    throw new ValidationError('Use a JPG or PNG photo');
  }
  let input: Buffer;
  try {
    input = await file.toBuffer();
  } catch {
    throw new ValidationError(`The photo is larger than ${config.UPLOAD_MAX_MB} MB`);
  }
  const problem = uploadProblem(input, mime);
  if (problem) throw new ValidationError(problem);
  return squarePhoto(input);
}

/**
 * For a document that was just uploaded for a person with no photo yet: the
 * first picture in it that could be their photo is stored, and its reference
 * ('db:<id>') comes back for the person's row. Null when the document holds
 * no such picture, is itself a photo or a scan, or cannot be read; it never
 * throws, so an upload is never lost over it.
 */
export async function storePhotoFrom(tx: DbOrTx, bytes: Buffer, mimeType: string): Promise<string | null> {
  if (mimeType.startsWith('image/') || !canRead(mimeType)) return null;
  try {
    const { images } = await readDocument(bytes, mimeType);
    const [first] = await photoCandidates(images);
    if (!first) return null;
    const photo = await squarePhoto(Buffer.from(first.slice(first.indexOf(',') + 1), 'base64'));
    return (await storeBuffer(tx, photo, 'photo.jpg', 'image/jpeg', { asIs: true })).storedName;
  } catch (err) {
    if (err instanceof ValidationError) return null;
    throw err;
  }
}
