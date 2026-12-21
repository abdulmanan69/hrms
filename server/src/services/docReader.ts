/**
 * Reads the text of a PDF, a photo or a Word file on this server: no document
 * leaves it. A PDF with a text layer is read as it is; a scan or a photo goes
 * through OCR (the OCRia-nano models when they are installed, see the
 * Dockerfile, else Tesseract). Both go through LiteParse. A .docx is unpacked
 * here (services/docx.ts) and needs no OCR unless it is only a picture.
 *
 * The pictures placed in a PDF or a Word file come back with the text, so a
 * profile photo in a resume can be offered (services/docPhotos.ts).
 *
 * The work runs in one separate worker process, one document at a time, with
 * a deadline, so a slow or broken file never holds up the API. The worker is
 * shut down after a few idle minutes to give its memory back.
 */
import { ValidationError } from '../lib/errors.js';
import { readDocx } from './docx.js';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const READABLE = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp', DOCX]);
/** said when a file of another kind is given */
export const READABLE_HINT = 'Only a PDF, a Word file (.docx) or a photo (JPG, PNG) can be read';
const TIMEOUT_MS = 60_000;
const IDLE_MS = 3 * 60_000;
const MAX_PAGES = 4;

/** a picture that fills this much of its page is the page itself (a scan), not a photo on it */
const PAGE_SHARE = 0.4;
/** a Word file with less text than this and a picture in it is read as a picture */
const THIN_TEXT = 40;

interface Parser {
  parse(input: Buffer): Promise<{
    text: string;
    pages?: Array<{ pageNum: number; width: number; height: number }>;
    images?: Array<{ page: number; bbox: { width: number; height: number }; duplicateOf?: string; bytes?: Uint8Array }>;
  }>;
  close(): Promise<void> | void;
}

export interface DocumentRead {
  /** the text, as laid out on the page */
  text: string;
  /** the pictures placed in the document, in order; none for a photo or a scan */
  images: Buffer[];
}

let parser: Parser | null = null;
let idle: NodeJS.Timeout | null = null;
let queue: Promise<unknown> = Promise.resolve();
let backend: 'ocria-nano' | 'tesseract' | null = null;

export const canRead = (mimeType: string) => READABLE.has(mimeType);

async function open(): Promise<Parser> {
  if (parser) return parser;
  let lib: typeof import('@llamaindex/liteparse');
  try {
    lib = await import('@llamaindex/liteparse');
  } catch {
    throw new ValidationError('Reading documents is not set up on this server');
  }
  const installed = lib.models.list().some((m) => m.name === 'ocria-nano' && m.complete);
  backend = installed ? 'ocria-nano' : 'tesseract';
  parser = new lib.LiteParse({ ocrBackend: backend, outputFormat: 'text', quiet: true, numWorkers: 1, maxPages: MAX_PAGES, poolSize: 1, parseTimeoutMs: TIMEOUT_MS, extractImages: true }) as unknown as Parser;
  return parser;
}

function rest(): void {
  if (idle) clearTimeout(idle);
  idle = setTimeout(() => {
    const p = parser;
    parser = null;
    idle = null;
    void Promise.resolve(p?.close()).catch(() => undefined);
  }, IDLE_MS);
  idle.unref();
}

/** One document through the worker, in turn. */
function parse(bytes: Buffer): Promise<DocumentRead> {
  const run = queue.then(async () => {
    const p = await open();
    try {
      const r = await p.parse(bytes);
      const area = new Map((r.pages ?? []).map((pg) => [pg.pageNum, pg.width * pg.height]));
      const images = (r.images ?? [])
        .filter((i) => i.bytes && !i.duplicateOf && i.bbox.width * i.bbox.height < PAGE_SHARE * (area.get(i.page) ?? Infinity))
        .map((i) => Buffer.from(i.bytes!));
      return { text: r.text, images };
    } catch (err) {
      if (err instanceof ValidationError) throw err;
      throw new ValidationError(err instanceof Error && err.name === 'ParseTimeoutError' ? 'Reading the document took too long' : 'The document could not be read');
    } finally {
      rest();
    }
  });
  queue = run.catch(() => undefined);
  return run;
}

/** The text and the pictures of a document. Throws a ValidationError the user can read when it cannot be read. */
export async function readDocument(bytes: Buffer, mimeType: string): Promise<DocumentRead> {
  if (mimeType === 'application/msword') throw new ValidationError('An old Word file (.doc) cannot be read. Save it as .docx or PDF');
  if (!canRead(mimeType)) throw new ValidationError(READABLE_HINT);
  if (mimeType !== DOCX) return parse(bytes);
  const doc = readDocx(bytes);
  if (doc.text.length >= THIN_TEXT || doc.images.length === 0) return doc;
  // a Word file that only holds a scan: read the largest picture in it
  const largest = doc.images.reduce((a, b) => (b.length > a.length ? b : a));
  try {
    const scan = await parse(largest);
    return { text: `${doc.text}\n${scan.text}`.trim(), images: doc.images.filter((i) => i !== largest) };
  } catch {
    return doc;
  }
}

/** Which engine reads scans and photos; null until the first document is read. */
export const readerBackend = () => backend;
