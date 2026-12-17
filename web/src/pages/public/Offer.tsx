/**
 * The page a candidate opens from their offer link. No sign-in: it shows the
 * offer, and the candidate accepts it by drawing a signature and typing their
 * name. Signing makes the signed offer letter and tells HR.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Eraser, Loader2 } from 'lucide-react';
import { API_BASE, ApiError } from '../../lib/api';
import type { PublicOffer } from '../../api/recruitment';
import { date, dateTime, money } from '../../lib/format';
import { CardPhotoField, type CardPhoto } from './CardScanner';

async function call<T>(path: string, body?: FormData): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/public${path}`, {
      method: body ? 'POST' : 'GET',
      credentials: 'omit',
      body,
    });
  } catch {
    throw new ApiError(0, 'offline', 'Could not reach the server. Check your internet and try again');
  }
  if (!res.ok) {
    let data: { error?: string; message?: string } = {};
    try {
      data = await res.json();
    } catch {
      // not JSON
    }
    const message = res.status === 429 ? 'Too many tries. Wait a few minutes and try again' : (data.message ?? `Something went wrong (${res.status})`);
    // "signedName: Type your full name" reads better without the field name
    throw new ApiError(res.status, data.error ?? 'request_error', message.replace(/^[a-zA-Z]+: /, ''));
  }
  return res.json() as Promise<T>;
}

export function Offer() {
  const { token = '' } = useParams();
  const q = useQuery({ queryKey: ['public-offer', token], queryFn: () => call<PublicOffer>(`/offer/${encodeURIComponent(token)}`), retry: false, staleTime: Infinity });
  const [name, setName] = useState('');
  const [agree, setAgree] = useState(false);
  const [signature, setSignature] = useState<string | null>(null);
  const [front, setFront] = useState<CardPhoto | null>(null);
  const [back, setBack] = useState<CardPhoto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [signedAt, setSignedAt] = useState<string | null>(null);

  useEffect(() => {
    if (q.data) document.title = `Your offer · ${q.data.company}`;
  }, [q.data]);

  if (q.isLoading) {
    return (
      <Shell>
        <div className="grid place-items-center py-24 text-ink-3">
          <Loader2 size={20} strokeWidth={1.5} className="animate-spin" />
        </div>
      </Shell>
    );
  }
  if (q.error || !q.data) {
    const gone = q.error instanceof ApiError && q.error.status === 404;
    return (
      <Shell>
        <Notice
          title={gone ? 'This offer link does not exist' : 'The offer could not be loaded'}
          body={gone ? 'Check that you opened the whole link, or ask the person who sent it to send it again.' : (q.error?.message ?? 'Check your internet and try again.')}
        />
      </Shell>
    );
  }
  const o = q.data;
  const accepted = signedAt ?? o.acceptedAt;

  const send = async () => {
    setError(null);
    if (!front) return setError('Add a photo of the front of your CNIC');
    if (!back) return setError('Add a photo of the back of your CNIC');
    if (!signature) return setError('Draw your signature in the box');
    if (name.trim().length < 3) return setError('Type your full name');
    if (!agree) return setError('Tick the box to accept the offer');
    setBusy(true);
    try {
      // fields first: the server reads them before the two photos
      const body = new FormData();
      body.append('signedName', name.trim());
      body.append('signature', signature);
      body.append('agree', 'true');
      body.append('cnicFront', front.blob, 'cnic-front.jpg');
      body.append('cnicBack', back.blob, 'cnic-back.jpg');
      const done = await call<{ acceptedAt: string }>(`/offer/${encodeURIComponent(token)}/accept`, body);
      setSignedAt(done.acceptedAt);
      window.scrollTo({ top: 0 });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) void q.refetch();
      setError(err instanceof Error ? err.message : 'The offer was not signed. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell company={o.company} logo={o.logo}>
      {accepted && (
        <div className="card mb-4 px-6 py-8 text-center">
          <CheckCircle2 size={36} strokeWidth={1.5} className="mx-auto text-good" />
          <h1 className="mt-3 text-xl font-medium">Offer accepted</h1>
          <p className="mx-auto mt-2 max-w-sm text-sm text-ink-2">
            Signed{(signedAt ? name.trim() : o.signedName) ? ` by ${signedAt ? name.trim() : o.signedName}` : ''} on {dateTime(accepted)}. {o.company} has your signed offer and your CNIC, and will contact you about joining.
          </p>
          <p className="mt-4 text-xs text-ink-3">You can close this page now.</p>
        </div>
      )}
      {!accepted && o.state === 'closed' && (
        <div className="card mb-4 px-6 py-6 text-center">
          <h1 className="text-lg font-medium">This offer is no longer open</h1>
          <p className="mx-auto mt-2 max-w-sm text-sm text-ink-2">It cannot be signed now. Contact the person who sent it to you.</p>
        </div>
      )}

      <div className="card px-5 py-6 sm:px-7">
        <p className="text-sm text-ink-3">Offer of employment · {date(o.offeredOn.slice(0, 10))}</p>
        <h1 className="mt-1 text-2xl font-medium leading-tight tracking-[-0.01em]">Dear {o.name},</h1>
        <p className="mt-2 text-sm text-ink-2">{o.company} is pleased to offer you the following.</p>
        <dl className="mt-5 divide-y divide-line border-y border-line">
          <Line label="Position" value={o.position} />
          <Line label="Monthly salary" value={`PKR ${money(o.amount)}`} strong note="Gross, before deductions" />
          <Line label="Joining date" value={o.joiningDate ? date(o.joiningDate) : 'To be agreed'} />
          {o.trainingStart && (
            <Line label="Training" value={o.trainingEnd && o.trainingEnd !== o.trainingStart ? `${date(o.trainingStart)} to ${date(o.trainingEnd)}` : date(o.trainingStart)} />
          )}
          {o.trainingStart && o.stipend ? <Line label="Stipend during training" value={`PKR ${money(o.stipend)} a month`} note="Paid in place of the salary for the training days" /> : null}
        </dl>
        <h2 className="mt-5 text-sm font-medium">Terms</h2>
        <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-ink-2">{o.terms}</p>
      </div>

      {!accepted && o.state === 'open' && (
        <form
          className="card mt-4 px-5 py-6 sm:px-7"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy) void send();
          }}
        >
          <h2 className="text-sm font-medium">1. Your CNIC</h2>
          <p className="mt-1 text-sm text-ink-2">Scan both sides of your original CNIC. Every word must be easy to read.</p>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <CardPhotoField label="Front of the CNIC" hint="front side" value={front} onChange={setFront} />
            <CardPhotoField label="Back of the CNIC" hint="back side" value={back} onChange={setBack} />
          </div>
          <h2 className="mt-7 border-t border-line pt-6 text-sm font-medium">2. Sign to accept</h2>
          <p className="mt-1 text-sm text-ink-2">Draw your signature with your finger or the mouse, then type your name.</p>
          <div className="mt-4">
            <SignaturePad onChange={setSignature} />
          </div>
          <label className="mt-4 block">
            <span className="mb-1.5 block text-sm text-ink-2">Your full name</span>
            <input className="input h-11" value={name} maxLength={80} autoComplete="name" onChange={(e) => setName(e.target.value)} placeholder={o.name} />
          </label>
          <label className="mt-4 flex cursor-pointer items-start gap-3 text-sm">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-brand" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
            <span>I have read this offer and its terms, and I accept it. I understand that my signature here counts as my written signature.</span>
          </label>
          {error && (
            <p role="alert" className="mt-4 rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">
              {error}
            </p>
          )}
          <button type="submit" className="btn-primary mt-5 h-11 w-full justify-center text-[15px]" disabled={busy}>
            {busy && <Loader2 size={16} strokeWidth={1.5} className="animate-spin" />}
            {busy ? 'Signing' : 'Sign and accept the offer'}
          </button>
        </form>
      )}
    </Shell>
  );
}

function Line({ label, value, strong, note }: { label: string; value: string; strong?: boolean; note?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-3">
      <dt className="text-sm text-ink-3">{label}</dt>
      <dd className="text-right">
        <span className={strong ? 'num text-lg font-medium' : 'text-sm font-medium'}>{value}</span>
        {note && <span className="block text-xs text-ink-3">{note}</span>}
      </dd>
    </div>
  );
}

function Shell({ company, logo, children }: { company?: string; logo?: string | null; children: ReactNode }) {
  return (
    <div className="min-h-screen bg-bg px-4 py-8 sm:py-12">
      <div className="mx-auto w-full max-w-xl">
        {company && (
          <div className="mb-6 flex items-center gap-3">
            {logo ? (
              <img src={logo} alt={`${company} logo`} className="h-10 w-auto max-w-[160px] object-contain" />
            ) : (
              <span className="grid h-7 w-7 place-items-center rounded-md bg-ink text-xs font-semibold text-white">{company.charAt(0).toUpperCase()}</span>
            )}
            <span className="text-[15px] font-semibold">{company}</span>
          </div>
        )}
        {children}
      </div>
    </div>
  );
}

function Notice({ title, body }: { title: string; body: string }) {
  return (
    <div className="card mt-16 px-6 py-12 text-center">
      <h1 className="text-xl font-medium">{title}</h1>
      <p className="mx-auto mt-2 max-w-sm text-sm text-ink-2">{body}</p>
    </div>
  );
}

/**
 * A box to sign in. Gives the signature as a PNG data URL (dark ink on a
 * clear background), or null while the box is empty.
 */
function SignaturePad({ onChange }: { onChange: (png: string | null) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const inked = useRef(0);
  const [empty, setEmpty] = useState(true);

  // the drawing surface matches the box on screen, at the screen's pixel density
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const box = c.getBoundingClientRect();
    c.width = Math.round(box.width * ratio);
    c.height = Math.round(box.height * ratio);
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.scale(ratio, ratio);
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#171717';
  }, []);

  const at = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top };
  };
  const clear = () => {
    const c = ref.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.restore();
    inked.current = 0;
    setEmpty(true);
    onChange(null);
  };

  return (
    <div>
      <div className="relative">
        <canvas
          ref={ref}
          aria-label="Signature box"
          className="h-40 w-full touch-none select-none rounded-lg border border-dashed border-line bg-surface"
          onPointerDown={(e) => {
            // keeps a stroke that leaves the box from selecting the text around it
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            drawing.current = true;
            const ctx = e.currentTarget.getContext('2d');
            const p = at(e);
            ctx?.beginPath();
            ctx?.moveTo(p.x, p.y);
          }}
          onPointerMove={(e) => {
            if (!drawing.current) return;
            const ctx = e.currentTarget.getContext('2d');
            const p = at(e);
            ctx?.lineTo(p.x, p.y);
            ctx?.stroke();
            inked.current += 1;
          }}
          onPointerUp={(e) => {
            if (!drawing.current) return;
            drawing.current = false;
            // a tap or a dot is not a signature
            if (inked.current >= 8) {
              setEmpty(false);
              onChange(e.currentTarget.toDataURL('image/png'));
            }
          }}
          onPointerCancel={() => {
            drawing.current = false;
          }}
        />
        {empty && <span className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-ink-3">Sign here</span>}
      </div>
      <button type="button" className="btn-ghost btn-sm mt-1" onClick={clear} disabled={empty}>
        <Eraser size={14} strokeWidth={1.5} /> Clear and sign again
      </button>
    </div>
  );
}
