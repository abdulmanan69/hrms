/**
 * Photographing an identity card on the offer page.
 *
 * The scanner opens the back camera with a card-shaped frame. The candidate
 * fits the card in the frame and takes the photo; only what is inside the
 * frame is kept, so the result is the card and nothing else, at the camera's
 * full sharpness. Where the camera cannot be used (no permission, a desktop
 * without one), a photo can be chosen from the device instead.
 */
import { useEffect, useRef, useState } from 'react';
import { Camera, Check, ImageUp, Loader2, RotateCcw, X } from 'lucide-react';

/** an ID-1 card (CNIC, bank card) is 85.6 mm by 54 mm */
const CARD_RATIO = 85.6 / 54;
/** the frame takes this share of the camera view's width */
const FRAME_SHARE = 0.88;
/** kept around the frame, so a card a little outside the lines is not cut */
const MARGIN = 0.04;
const MAX_SIDE = 2400;
const MIN_SHORT_SIDE = 480;

export interface CardPhoto {
  blob: Blob;
  /** object URL of the blob, for the preview */
  url: string;
}

const toJpeg = (canvas: HTMLCanvasElement) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));

/** A photo picked from the device, turned upright and brought down to scan size. */
async function fromFile(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/')) throw new Error('Choose a photo (JPG or PNG)');
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('This photo could not be opened. Take it again');
  }
  if (Math.min(bitmap.width, bitmap.height) < MIN_SHORT_SIDE) {
    bitmap.close();
    throw new Error('This photo is too small to read. Take it again, closer to the card');
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This photo could not be opened. Take it again');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await toJpeg(canvas);
  if (!blob) throw new Error('This photo could not be opened. Take it again');
  return blob;
}

/** One side of the card: an empty tile to start the scan, or the photo taken with a way to take it again. */
export function CardPhotoField({ label, hint, value, onChange }: { label: string; hint: string; value: CardPhoto | null; onChange: (photo: CardPhoto | null) => void }) {
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);

  const keep = (blob: Blob) => {
    if (value) URL.revokeObjectURL(value.url);
    setError(null);
    onChange({ blob, url: URL.createObjectURL(blob) });
  };
  const pick = async (f: File) => {
    setBusy(true);
    setError(null);
    try {
      keep(await fromFile(f));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'This photo could not be used');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <p className="mb-1.5 text-sm text-ink-2">{label}</p>
      {value ? (
        <div className="overflow-hidden rounded-lg border border-line bg-raised">
          <img src={value.url} alt={label} className="aspect-[1.586] w-full object-contain" />
          <div className="flex items-center justify-between gap-2 border-t border-line bg-surface px-3 py-2">
            <span className="flex items-center gap-1.5 text-xs text-good">
              <Check size={14} strokeWidth={2} /> Photo added
            </span>
            <button type="button" className="btn-ghost btn-sm" onClick={() => setScanning(true)}>
              <RotateCcw size={14} strokeWidth={1.5} /> Take again
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="flex aspect-[1.586] w-full flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-line bg-surface px-4 text-center transition-colors hover:bg-raised"
          onClick={() => setScanning(true)}
          disabled={busy}
        >
          {busy ? <Loader2 size={22} strokeWidth={1.5} className="animate-spin text-ink-3" /> : <Camera size={22} strokeWidth={1.5} className="text-brand" />}
          <span className="text-sm font-medium">Scan the {hint}</span>
          <span className="text-xs text-ink-3">Opens the camera</span>
        </button>
      )}
      <button type="button" className="mt-1 text-xs text-ink-3 underline underline-offset-2 hover:text-ink" onClick={() => file.current?.click()} disabled={busy}>
        Or choose a photo from this device
      </button>
      <input
        ref={file}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void pick(f);
        }}
      />
      {error && (
        <p role="alert" className="mt-1 text-xs text-bad">
          {error}
        </p>
      )}
      {scanning && (
        <Scanner
          title={`Scan the ${hint}`}
          onClose={() => setScanning(false)}
          onPhoto={(blob) => {
            keep(blob);
            setScanning(false);
          }}
          onNoCamera={(failed) => {
            setScanning(false);
            if (failed) setError('The camera could not be opened. Allow camera access, or choose a photo from this device');
            else file.current?.click();
          }}
        />
      )}
    </div>
  );
}

/** Full-screen camera with the card frame. Gives the photo of what is inside the frame. */
function Scanner({ title, onClose, onPhoto, onNoCamera }: { title: string; onClose: () => void; onPhoto: (blob: Blob) => void; onNoCamera: (failed: boolean) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [ready, setReady] = useState(false);
  const [shot, setShot] = useState<{ blob: Blob; url: string } | null>(null);

  useEffect(() => {
    let closed = false;
    const start = async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('no camera');
        const s = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } },
        });
        if (closed) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream.current = s;
        if (video.current) {
          video.current.srcObject = s;
          await video.current.play().catch(() => undefined);
        }
      } catch {
        if (!closed) onNoCamera(true);
      }
    };
    void start();
    // the page behind must not scroll while the camera is open
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      closed = true;
      stream.current?.getTracks().forEach((t) => t.stop());
      document.body.style.overflow = overflow;
    };
    // the camera opens once, when the scanner appears
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(
    () => () => {
      if (shot) URL.revokeObjectURL(shot.url);
    },
    [shot],
  );

  const capture = async () => {
    const v = video.current;
    const box = view.current?.getBoundingClientRect();
    if (!v || !box || !v.videoWidth) return;
    // the video covers the view: find which part of the camera picture the frame shows
    const scale = Math.max(box.width / v.videoWidth, box.height / v.videoHeight);
    const frameW = box.width * FRAME_SHARE;
    const frameH = frameW / CARD_RATIO;
    const grow = 1 + MARGIN * 2;
    const sw = Math.min(v.videoWidth, (frameW * grow) / scale);
    const sh = Math.min(v.videoHeight, (frameH * grow) / scale);
    const sx = (v.videoWidth - sw) / 2;
    const sy = (v.videoHeight - sh) / 2;
    const out = Math.min(1, MAX_SIDE / Math.max(sw, sh));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(sw * out);
    canvas.height = Math.round(sh * out);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(v, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    const blob = await toJpeg(canvas);
    if (blob) setShot({ blob, url: URL.createObjectURL(blob) });
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black text-white" role="dialog" aria-modal="true" aria-label={title}>
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <p className="text-sm font-medium">{title}</p>
        <button type="button" className="grid h-9 w-9 place-items-center rounded-lg text-white/80 hover:bg-white/10 hover:text-white" onClick={onClose} aria-label="Close the camera">
          <X size={20} strokeWidth={1.5} />
        </button>
      </div>

      <div ref={view} className="relative min-h-0 flex-1 overflow-hidden">
        <video ref={video} playsInline muted autoPlay className={`absolute inset-0 h-full w-full object-cover ${shot ? 'invisible' : ''}`} onLoadedMetadata={() => setReady(true)} />
        {shot ? (
          <div className="absolute inset-0 grid place-items-center p-4">
            <img src={shot.url} alt="The photo taken" className="max-h-full max-w-full rounded-lg" />
          </div>
        ) : (
          <div className="pointer-events-none absolute inset-0 grid place-items-center">
            {/* the huge shadow darkens everything outside the frame */}
            <div className="relative rounded-xl shadow-[0_0_0_9999px_rgba(0,0,0,0.55)]" style={{ width: `${FRAME_SHARE * 100}%`, aspectRatio: String(CARD_RATIO) }}>
              <span className="absolute -left-px -top-px h-7 w-7 rounded-tl-xl border-l-[3px] border-t-[3px] border-white" />
              <span className="absolute -right-px -top-px h-7 w-7 rounded-tr-xl border-r-[3px] border-t-[3px] border-white" />
              <span className="absolute -bottom-px -left-px h-7 w-7 rounded-bl-xl border-b-[3px] border-l-[3px] border-white" />
              <span className="absolute -bottom-px -right-px h-7 w-7 rounded-br-xl border-b-[3px] border-r-[3px] border-white" />
            </div>
            {!ready && <Loader2 size={24} strokeWidth={1.5} className="absolute animate-spin text-white/80" />}
          </div>
        )}
      </div>

      <div className="px-4 pb-6 pt-3 text-center">
        {shot ? (
          <>
            <p className="text-sm text-white/80">Can you read every word on the card? If not, take it again.</p>
            <div className="mt-3 flex justify-center gap-3">
              <button type="button" className="inline-flex h-11 items-center gap-2 rounded-lg border border-white/30 px-5 text-sm font-medium hover:bg-white/10" onClick={() => setShot(null)}>
                <RotateCcw size={16} strokeWidth={1.5} /> Take again
              </button>
              <button type="button" className="inline-flex h-11 items-center gap-2 rounded-lg bg-white px-5 text-sm font-medium text-black hover:bg-white/90" onClick={() => onPhoto(shot.blob)}>
                <Check size={16} strokeWidth={2} /> Use this photo
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="text-sm text-white/80">Put the card on a dark, flat surface. Fit it inside the frame, in good light, without glare.</p>
            <button
              type="button"
              className="mx-auto mt-3 grid h-16 w-16 place-items-center rounded-full border-4 border-white/40 bg-white text-black transition-transform active:scale-95 disabled:opacity-40"
              onClick={() => void capture()}
              disabled={!ready}
              aria-label="Take the photo"
            >
              <Camera size={24} strokeWidth={1.5} />
            </button>
            <button type="button" className="mt-3 inline-flex items-center gap-1.5 text-xs text-white/70 underline underline-offset-2 hover:text-white" onClick={() => onNoCamera(false)}>
              <ImageUp size={14} strokeWidth={1.5} /> Choose a photo instead
            </button>
          </>
        )}
      </div>
    </div>
  );
}
