/**
 * The page an applicant opens from an application link. No sign-in: it draws
 * the form HR set up, sends the answers and the CV, and says thank you.
 * Built for a phone first, since that is where the link is opened.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, FileText, Loader2, Paperclip, X } from 'lucide-react';
import { FIELD_LABEL, applyApi, type ApplyField, type ApplyQuestion, type PublicApplyForm } from '../../api/apply';
import { ApiError } from '../../lib/api';
import { cnicInput, fileSize } from '../../lib/format';

export interface ApplyValues {
  firstName: string;
  lastName: string;
  phone: string;
  email: string;
  altPhone: string;
  cnic: string;
  dateOfBirth: string;
  gender: string;
  address: string;
  city: string;
  coverNote: string;
  position: string;
  answers: Record<string, string>;
  consent: boolean;
  /** never shown to people; a script that fills it gives itself away */
  website: string;
}

export const EMPTY_VALUES: ApplyValues = {
  firstName: '',
  lastName: '',
  phone: '',
  email: '',
  altPhone: '',
  cnic: '',
  dateOfBirth: '',
  gender: '',
  address: '',
  city: '',
  coverNote: '',
  position: '',
  answers: {},
  consent: false,
  website: '',
};

type Errors = Record<string, string>;
const ACCEPT = '.pdf,.doc,.docx,.jpg,.jpeg,.png,.webp';
const qKey = (q: ApplyQuestion, i: number) => q.id ?? `new_${i}`;

/** What can be told before sending: the empty required boxes. The server checks the rest. */
function missing(form: PublicApplyForm, v: ApplyValues, cv: File | null): Errors {
  const e: Errors = {};
  if (!v.firstName.trim()) e.firstName = 'Enter your first name';
  if (!v.lastName.trim()) e.lastName = 'Enter your last name';
  if (!v.phone.trim()) e.phone = 'Enter your phone number';
  if (!form.position && !v.position.trim()) e.position = form.positions.length ? 'Choose the job you are applying for' : 'Type the job you are applying for';
  const need = (f: ApplyField) => form.fields[f] === 'required';
  if (need('email') && !v.email.trim()) e.email = 'Enter your email address';
  if (need('altPhone') && !v.altPhone.trim()) e.altPhone = 'Enter a second phone number';
  if (need('cnic') && v.cnic.replace(/\D/g, '').length !== 13) e.cnic = 'Enter the 13 digits of your CNIC';
  if (need('dateOfBirth') && !v.dateOfBirth) e.dateOfBirth = 'Enter your date of birth';
  if (need('gender') && !v.gender) e.gender = 'Choose one';
  if (need('address') && !v.address.trim()) e.address = 'Enter your address';
  if (need('city') && !v.city.trim()) e.city = 'Enter your city';
  if (need('coverNote') && !v.coverNote.trim()) e.coverNote = 'Write a few lines about yourself';
  if (need('cv') && !cv) e.cv = 'Attach your CV';
  if (cv && cv.size > form.maxUploadMb * 1024 * 1024) e.cv = `The file is larger than ${form.maxUploadMb} MB`;
  form.questions.forEach((q, i) => {
    if (q.required && !(v.answers[qKey(q, i)] ?? '').trim()) e[`q_${qKey(q, i)}`] = 'Please answer this';
  });
  if (form.consent && !v.consent) e.consent = 'Please tick this box to send your application';
  return e;
}

export function Apply() {
  const { token = '' } = useParams();
  const q = useQuery({ queryKey: ['public-apply', token], queryFn: () => applyApi.publicForm(token), retry: false, staleTime: Infinity });
  const [values, setValues] = useState<ApplyValues>(EMPTY_VALUES);
  const [cv, setCv] = useState<File | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [thanks, setThanks] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (q.data) document.title = `${q.data.title} · ${q.data.company}`;
  }, [q.data]);

  const showErrors = (e: Errors) => {
    setErrors(e);
    // bring the first box that needs attention into view
    requestAnimationFrame(() => formRef.current?.querySelector('[data-problem="true"]')?.scrollIntoView({ behavior: 'smooth', block: 'center' }));
  };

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
    const closed = q.error instanceof ApiError && q.error.status === 410;
    const gone = q.error instanceof ApiError && q.error.status === 404;
    return (
      <Shell>
        <Notice
          title={closed ? 'This link is closed' : gone ? 'This link does not exist' : 'The form could not be loaded'}
          body={
            closed
              ? 'It no longer takes applications. Ask the person who sent it to you for a new link.'
              : gone
                ? 'Check that you opened the whole link, or ask the person who sent it to send it again.'
                : (q.error?.message ?? 'Check your internet and try again.')
          }
          action={!closed && !gone ? { label: 'Try again', onClick: () => void q.refetch() } : undefined}
        />
      </Shell>
    );
  }
  const form = q.data;

  if (thanks) {
    return (
      <Shell company={form.company} logo={form.logo}>
        <div className="card px-6 py-12 text-center">
          <CheckCircle2 size={36} strokeWidth={1.5} className="mx-auto text-good" />
          <h1 className="mt-4 text-xl font-medium">Application sent</h1>
          <p className="mx-auto mt-2 max-w-sm text-sm text-ink-2">{thanks}</p>
          <p className="mt-6 text-xs text-ink-3">You can close this page now.</p>
        </div>
      </Shell>
    );
  }

  const send = async () => {
    setFailure(null);
    const local = missing(form, values, cv);
    if (Object.keys(local).length) return showErrors(local);
    setBusy(true);
    try {
      const done = await applyApi.send(token, values, cv);
      setThanks(done.thanks);
      window.scrollTo({ top: 0 });
    } catch (err) {
      if (err instanceof ApiError && err.details && Object.keys(err.details).length) {
        showErrors(Object.fromEntries(Object.entries(err.details).map(([k, m]) => [k, m[0] ?? 'Check this'])));
        setFailure('Some answers need attention. They are marked in red.');
      } else if (err instanceof ApiError && err.status === 410) {
        setFailure('This link has just been closed, so the form was not sent.');
      } else {
        setFailure(err instanceof Error ? err.message : 'The form was not sent. Try again.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell company={form.company} logo={form.logo}>
      <form
        ref={formRef}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void send();
        }}
      >
        <ApplyFormView
          form={form}
          values={values}
          onChange={(patch) => {
            setValues((v) => ({ ...v, ...patch }));
            // a box being fixed stops shouting
            setErrors((e) => {
              const next = { ...e };
              for (const k of Object.keys(patch)) delete next[k];
              if (patch.answers) for (const k of Object.keys(next)) if (k.startsWith('q_')) delete next[k];
              return next;
            });
          }}
          cv={cv}
          onCv={(f) => {
            setCv(f);
            setErrors(({ cv: _cv, ...rest }) => rest);
          }}
          errors={errors}
        />
        {failure && (
          <p role="alert" className="mt-4 rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">
            {failure}
          </p>
        )}
        <button type="submit" className="btn-primary mt-6 h-11 w-full justify-center text-[15px]" disabled={busy}>
          {busy && <Loader2 size={16} strokeWidth={1.5} className="animate-spin" />}
          {busy ? 'Sending' : 'Send application'}
        </button>
        <p className="mt-3 text-center text-xs text-ink-3">Your details go only to {form.company}'s hiring team.</p>
      </form>
    </Shell>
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

function Notice({ title, body, action }: { title: string; body: string; action?: { label: string; onClick: () => void } }) {
  return (
    <div className="card mt-16 px-6 py-12 text-center">
      <h1 className="text-xl font-medium">{title}</h1>
      <p className="mx-auto mt-2 max-w-sm text-sm text-ink-2">{body}</p>
      {action && (
        <button className="btn-secondary mt-6" onClick={action.onClick}>
          {action.label}
        </button>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* The form itself: also drawn as the preview in the form builder       */
/* ------------------------------------------------------------------ */

export function ApplyFormView({
  form,
  values,
  onChange,
  cv,
  onCv,
  errors = {},
}: {
  form: PublicApplyForm;
  values: ApplyValues;
  onChange: (patch: Partial<ApplyValues>) => void;
  cv: File | null;
  onCv: (f: File | null) => void;
  errors?: Errors;
}) {
  const shown = (f: ApplyField) => form.fields[f] !== 'hidden';
  const need = (f: ApplyField) => form.fields[f] === 'required';
  const text = (key: keyof ApplyValues & string) => ({
    className: `input h-11 ${errors[key] ? '!border-bad' : ''}`,
    value: values[key] as string,
    onChange: (e: { target: { value: string } }) => onChange({ [key]: e.target.value } as Partial<ApplyValues>),
    'aria-invalid': !!errors[key] || undefined,
  });

  return (
    <div className="space-y-4">
      <div className="card px-5 py-6 sm:px-7">
        <h1 className="text-2xl font-medium leading-tight tracking-[-0.01em]">{form.title}</h1>
        {form.position && (
          <p className="mt-2 inline-flex rounded-md bg-brand-soft px-2 py-1 text-sm font-medium text-brand">{form.position}</p>
        )}
        {form.intro && <p className="mt-3 whitespace-pre-line text-sm text-ink-2">{form.intro}</p>}
      </div>

      <Section title="About you">
        {!form.position && (
          <Row label="Job you are applying for" required error={errors.position}>
            {form.positions.length ? (
              <select {...text('position')}>
                <option value="">Choose a job</option>
                {form.positions.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            ) : (
              <input {...text('position')} maxLength={80} placeholder="e.g. Customer support agent" />
            )}
          </Row>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Row label="First name" required error={errors.firstName}>
            <input {...text('firstName')} maxLength={60} autoComplete="given-name" />
          </Row>
          <Row label="Last name" required error={errors.lastName}>
            <input {...text('lastName')} maxLength={60} autoComplete="family-name" />
          </Row>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Row label="Phone number" required error={errors.phone} hint="The number we can call you on">
            <input {...text('phone')} type="tel" inputMode="tel" maxLength={30} autoComplete="tel" placeholder="0300 1234567" />
          </Row>
          {shown('altPhone') && (
            <Row label={FIELD_LABEL.altPhone} required={need('altPhone')} error={errors.altPhone}>
              <input {...text('altPhone')} type="tel" inputMode="tel" maxLength={30} />
            </Row>
          )}
          {shown('email') && (
            <Row label={FIELD_LABEL.email} required={need('email')} error={errors.email}>
              <input {...text('email')} type="email" inputMode="email" maxLength={160} autoComplete="email" />
            </Row>
          )}
          {shown('cnic') && (
            <Row label={FIELD_LABEL.cnic} required={need('cnic')} error={errors.cnic}>
              <input
                {...text('cnic')}
                inputMode="numeric"
                placeholder="35202-1234567-1"
                onChange={(e) => onChange({ cnic: cnicInput(e.target.value) })}
              />
            </Row>
          )}
          {shown('dateOfBirth') && (
            <Row label={FIELD_LABEL.dateOfBirth} required={need('dateOfBirth')} error={errors.dateOfBirth}>
              <input {...text('dateOfBirth')} type="date" max={new Date().toISOString().slice(0, 10)} autoComplete="bday" />
            </Row>
          )}
          {shown('gender') && (
            <Row label={FIELD_LABEL.gender} required={need('gender')} error={errors.gender}>
              <select {...text('gender')}>
                <option value="">Choose</option>
                <option value="male">Male</option>
                <option value="female">Female</option>
                <option value="other">Other</option>
              </select>
            </Row>
          )}
          {shown('city') && (
            <Row label={FIELD_LABEL.city} required={need('city')} error={errors.city}>
              <input {...text('city')} maxLength={80} list="apply-cities" autoComplete="address-level2" />
              <datalist id="apply-cities">
                {form.cities.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </Row>
          )}
        </div>
        {shown('address') && (
          <Row label={FIELD_LABEL.address} required={need('address')} error={errors.address}>
            <input {...text('address')} maxLength={160} autoComplete="street-address" />
          </Row>
        )}
      </Section>

      {form.questions.length > 0 && (
        <Section title="A few questions">
          {form.questions.map((q, i) => {
            const key = qKey(q, i);
            return (
              <Question
                key={key}
                q={q}
                value={values.answers[key] ?? ''}
                error={errors[`q_${key}`]}
                onChange={(v) => onChange({ answers: { ...values.answers, [key]: v } })}
              />
            );
          })}
        </Section>
      )}

      {(shown('cv') || shown('coverNote')) && (
        <Section title={shown('cv') ? 'Your CV' : 'About yourself'}>
          {shown('cv') && <CvBox file={cv} onFile={onCv} required={need('cv')} error={errors.cv} maxMb={form.maxUploadMb} />}
          {shown('coverNote') && (
            <Row label={FIELD_LABEL.coverNote} required={need('coverNote')} error={errors.coverNote} hint="Your experience, and why this job suits you">
              <textarea {...text('coverNote')} className="input" rows={4} maxLength={2000} />
            </Row>
          )}
        </Section>
      )}

      {form.consent && (
        <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line bg-surface px-4 py-3" data-problem={!!errors.consent}>
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-brand" checked={values.consent} onChange={(e) => onChange({ consent: e.target.checked })} />
          <span className="text-sm">
            {form.consent}
            {errors.consent && <span className="mt-1 block text-xs text-bad">{errors.consent}</span>}
          </span>
        </label>
      )}

      {/* off-screen on purpose: people never see or reach it */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label>
          Website
          <input tabIndex={-1} autoComplete="off" value={values.website} onChange={(e) => onChange({ website: e.target.value })} />
        </label>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card px-5 py-5 sm:px-7">
      <h2 className="mb-4 text-sm font-medium">{title}</h2>
      <div className="space-y-4">{children}</div>
    </section>
  );
}

function Row({ label, required, error, hint, children }: { label: string; required?: boolean; error?: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block" data-problem={!!error}>
      <span className="mb-1.5 block text-sm text-ink-2">
        {label}
        {required ? <span className="ml-0.5 text-bad">*</span> : <span className="ml-1 text-xs text-ink-3">optional</span>}
      </span>
      {children}
      {error ? <span className="mt-1 block text-xs text-bad">{error}</span> : hint ? <span className="mt-1 block text-xs text-ink-3">{hint}</span> : null}
    </label>
  );
}

function Question({ q, value, error, onChange }: { q: ApplyQuestion; value: string; error?: string; onChange: (v: string) => void }) {
  const common = { className: 'input h-11', value, onChange: (e: { target: { value: string } }) => onChange(e.target.value) };
  const options = q.type === 'yesno' ? ['Yes', 'No'] : q.options;

  // a few choices read best as buttons; a long list as a dropdown
  if (q.type === 'yesno' || (q.type === 'choice' && options.length <= 4)) {
    return (
      <fieldset data-problem={!!error}>
        <legend className="mb-1.5 block text-sm text-ink-2">
          {q.label}
          {q.required ? <span className="ml-0.5 text-bad">*</span> : <span className="ml-1 text-xs text-ink-3">optional</span>}
        </legend>
        <div className="flex flex-wrap gap-2">
          {options.map((o) => (
            <button
              key={o}
              type="button"
              aria-pressed={value === o}
              onClick={() => onChange(value === o && !q.required ? '' : o)}
              className={`h-11 min-w-20 rounded-lg border px-4 text-sm transition-colors ${
                value === o ? 'border-brand bg-brand-soft font-medium text-brand' : 'border-line bg-surface text-ink-2 hover:bg-raised'
              }`}
            >
              {o}
            </button>
          ))}
        </div>
        {error && <span className="mt-1 block text-xs text-bad">{error}</span>}
      </fieldset>
    );
  }
  return (
    <Row label={q.label} required={q.required} error={error}>
      {q.type === 'choice' ? (
        <select {...common}>
          <option value="">Choose</option>
          {options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
      ) : q.type === 'long' ? (
        <textarea {...common} className="input" rows={3} maxLength={2000} />
      ) : q.type === 'number' ? (
        <input {...common} inputMode="decimal" maxLength={12} onChange={(e) => onChange(e.target.value.replace(/[^\d.-]/g, ''))} />
      ) : q.type === 'date' ? (
        <input {...common} type="date" />
      ) : (
        <input {...common} maxLength={300} />
      )}
    </Row>
  );
}

function CvBox({ file, onFile, required, error, maxMb }: { file: File | null; onFile: (f: File | null) => void; required: boolean; error?: string; maxMb: number }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div data-problem={!!error}>
      <span className="mb-1.5 block text-sm text-ink-2">
        CV file
        {required ? <span className="ml-0.5 text-bad">*</span> : <span className="ml-1 text-xs text-ink-3">optional</span>}
      </span>
      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        className="sr-only"
        tabIndex={-1}
        onChange={(e) => {
          onFile(e.target.files?.[0] ?? null);
          e.target.value = '';
        }}
      />
      {file ? (
        <div className="flex items-center gap-3 rounded-lg border border-line bg-raised px-3 py-2.5">
          <FileText size={18} strokeWidth={1.5} className="shrink-0 text-ink-3" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{file.name}</p>
            <p className="text-xs text-ink-3">{fileSize(file.size)}</p>
          </div>
          <button type="button" className="icon-btn" aria-label="Remove the file" title="Remove" onClick={() => onFile(null)}>
            <X size={16} strokeWidth={1.5} />
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => input.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            onFile(e.dataTransfer.files?.[0] ?? null);
          }}
          className={`flex w-full flex-col items-center gap-1 rounded-lg border border-dashed px-4 py-6 text-center transition-colors ${
            error ? 'border-bad bg-bad-soft/40' : over ? 'border-brand bg-brand-soft' : 'border-line hover:bg-raised'
          }`}
        >
          <Paperclip size={18} strokeWidth={1.5} className="text-ink-3" />
          <span className="text-sm font-medium">Choose your CV</span>
          <span className="text-xs text-ink-3">PDF, Word or a photo, up to {maxMb} MB</span>
        </button>
      )}
      {error && <span className="mt-1 block text-xs text-bad">{error}</span>}
    </div>
  );
}
