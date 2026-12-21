/**
 * Reads the text of a PDF or a photo with LiteParse, on this server: no
 * document leaves it. A PDF with a text layer is read as it is; a scan or a
 * photo goes through OCR (the OCRia-nano models when they are installed, see
 * the Dockerfile, else Tesseract).
 *
 * The work runs in one separate worker process, one document at a time, with
 * a deadline, so a slow or broken file never holds up the API. The worker is
 * shut down after a few idle minutes to give its memory back.
 */
import { ValidationError } from '../lib/errors.js';

const READABLE = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
const TIMEOUT_MS = 60_000;
const IDLE_MS = 3 * 60_000;
const MAX_PAGES = 4;

interface Parser {
  parse(input: Buffer): Promise<{ text: string }>;
  close(): Promise<void> | void;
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
  parser = new lib.LiteParse({ ocrBackend: backend, outputFormat: 'text', quiet: true, numWorkers: 1, maxPages: MAX_PAGES, poolSize: 1, parseTimeoutMs: TIMEOUT_MS }) as unknown as Parser;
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

/** The text of a document, as laid out on the page. Throws a ValidationError the user can read when it cannot be read. */
export function readDocument(bytes: Buffer, mimeType: string): Promise<string> {
  if (!canRead(mimeType)) return Promise.reject(new ValidationError('Only a PDF or a photo (JPG, PNG) can be read'));
  const run = queue.then(async () => {
    const p = await open();
    try {
      return (await p.parse(bytes)).text;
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

/** Which engine reads scans and photos; null until the first document is read. */
export const readerBackend = () => backend;
