/**
 * Recruitment > Application links. HR makes a link, sends it to applicants,
 * and what they fill in arrives here and in the pipeline. Three parts:
 * the links, what came in through them, and the form applicants see.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Copy, ExternalLink, FileText, ImageUp, Lock, LockOpen, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react';
import {
  APPLY_FIELDS,
  FIELD_LABEL,
  MAX_QUESTIONS,
  QUESTION_TYPES,
  QUESTION_TYPE_LABEL,
  applyApi,
  applyUrl,
  type ApplyFormSettings,
  type ApplyLink,
  type ApplyQuestion,
  type FieldMode,
  type Submission,
} from '../../api/apply';
import { orgApi } from '../../api/recruitment';
import { useAuth } from '../../lib/auth';
import { date, label, relative } from '../../lib/format';
import {
  Card,
  CardHead,
  ConfirmModal,
  EmptyState,
  ErrorState,
  Field,
  FormError,
  ICON,
  Loading,
  Modal,
  PageHeader,
  Segmented,
  StatusTag,
  Tabs,
  Tag,
  toast,
} from '../../components/ui';
import { ApplyFormView, EMPTY_VALUES, type ApplyValues } from '../public/Apply';
import { invalidateRecruitment, usePositions, useRecruitUsers } from './shared';

type Tab = 'links' | 'submissions' | 'form';
const LINKS_KEY = ['recruitment', 'apply', 'links'];

async function copy(text: string, done = 'Link copied'): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    toast('Could not copy. Select the link and copy it by hand', 'bad');
  }
}

export function ApplyLinks() {
  const { can } = useAuth();
  const canManage = can('recruitment.manage');
  const [tab, setTab] = useState<Tab>('links');
  const [editing, setEditing] = useState<ApplyLink | 'new' | null>(null);
  const links = useQuery({ queryKey: LINKS_KEY, queryFn: applyApi.links });
  const total = links.data?.reduce((n, l) => n + l.submissions, 0);

  return (
    <div className="rise">
      <PageHeader
        title="Application links"
        subtitle="Send a link to an applicant. They fill in the form and attach their CV; it arrives in the pipeline with what is already known about them"
        actions={
          canManage && (
            <button className="btn-primary" onClick={() => setEditing('new')}>
              <Plus {...ICON} />
              New link
            </button>
          )
        }
      />
      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'links', label: 'Links', count: links.data?.length },
          { value: 'submissions', label: 'Applications received', count: total },
          { value: 'form', label: 'The form' },
        ]}
      />
      {tab === 'links' &&
        (links.isLoading ? (
          <Loading />
        ) : links.error ? (
          <ErrorState message={links.error.message} onRetry={() => links.refetch()} />
        ) : (
          <LinksTable links={links.data ?? []} canManage={canManage} onEdit={setEditing} onNew={() => setEditing('new')} />
        ))}
      {tab === 'submissions' && <Submissions links={links.data ?? []} />}
      {tab === 'form' && <FormBuilder canManage={canManage} />}
      <LinkModal open={editing !== null} link={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Links                                                                */
/* ------------------------------------------------------------------ */

function LinksTable({ links, canManage, onEdit, onNew }: { links: ApplyLink[]; canManage: boolean; onEdit: (l: ApplyLink) => void; onNew: () => void }) {
  const qc = useQueryClient();
  const [removing, setRemoving] = useState<ApplyLink | null>(null);
  const toggle = useMutation({
    mutationFn: (l: ApplyLink) => applyApi.updateLink(l.id, { active: !l.active }),
    onSuccess: (l) => {
      void qc.invalidateQueries({ queryKey: LINKS_KEY });
      toast(l.active ? 'Link reopened' : 'Link closed. It no longer takes applications');
    },
    onError: (e: Error) => toast(e.message, 'bad'),
  });
  const remove = useMutation({
    mutationFn: (l: ApplyLink) => applyApi.deleteLink(l.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: LINKS_KEY });
      setRemoving(null);
      toast('Link deleted');
    },
    onError: (e: Error) => toast(e.message, 'bad'),
  });

  if (links.length === 0) {
    return (
      <EmptyState
        title="No application links yet"
        hint="Make one link per job, or one general link where applicants choose the job. Send it by WhatsApp, SMS or email, or put it in a job post."
        action={
          canManage ? (
            <button className="btn-primary" onClick={onNew}>
              <Plus {...ICON} />
              New link
            </button>
          ) : undefined
        }
      />
    );
  }
  return (
    <Card>
      <ul className="divide-y divide-line">
        {links.map((l) => {
          const url = applyUrl(l);
          return (
            <li key={l.id} className="px-5 py-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-medium">{l.label}</p>
                    {l.state === 'open' ? <Tag tone="good">Open</Tag> : l.state === 'expired' ? <Tag tone="warn">Ended {date(l.expiresOn)}</Tag> : <Tag>Closed</Tag>}
                  </div>
                  <p className="mt-1 text-xs text-ink-3">
                    {l.positionApplied ?? 'Applicant chooses the job'}
                    {l.departmentName ? ` · ${l.departmentName}` : ''}
                    {l.source ? ` · Source ${l.source}` : ''} · Owner {l.ownerName ?? 'unassigned'}
                    {l.state === 'open' && l.expiresOn ? ` · Open until ${date(l.expiresOn)}` : ''}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-sm">
                    <span className="num font-medium">{l.submissions}</span> <span className="text-ink-3">application{l.submissions === 1 ? '' : 's'}</span>
                  </p>
                  <p className="text-xs text-ink-3">{l.lastSubmissionAt ? `Last ${relative(l.lastSubmissionAt)}` : 'None yet'}</p>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <input readOnly className="input num h-8 min-w-0 flex-1 basis-64 text-xs text-ink-2" value={url} aria-label={`Link for ${l.label}`} onFocus={(e) => e.target.select()} />
                <button className="btn-secondary btn-sm" onClick={() => void copy(url)}>
                  <Copy {...ICON} size={14} /> Copy
                </button>
                <button
                  className="btn-ghost btn-sm"
                  title="Copy a short message with the link, ready to paste in WhatsApp or SMS"
                  onClick={() => void copy(`${l.positionApplied ? `Apply for ${l.positionApplied}` : 'Apply for a job with us'} here: ${url}`, 'Message copied')}
                >
                  Copy message
                </button>
                <a className="icon-btn" href={url} target="_blank" rel="noreferrer" aria-label="Open the form in a new tab" title="Open the form">
                  <ExternalLink {...ICON} />
                </a>
                {canManage && (
                  <>
                    <button className="icon-btn" onClick={() => onEdit(l)} aria-label={`Edit ${l.label}`} title="Edit">
                      <Pencil {...ICON} />
                    </button>
                    <button
                      className="icon-btn"
                      disabled={toggle.isPending}
                      onClick={() => toggle.mutate(l)}
                      aria-label={l.active ? `Close ${l.label}` : `Reopen ${l.label}`}
                      title={l.active ? 'Close: stop taking applications' : 'Reopen'}
                    >
                      {l.active ? <Lock {...ICON} /> : <LockOpen {...ICON} />}
                    </button>
                    {l.submissions === 0 && (
                      <button className="icon-btn" onClick={() => setRemoving(l)} aria-label={`Delete ${l.label}`} title="Delete">
                        <Trash2 {...ICON} />
                      </button>
                    )}
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <ConfirmModal
        open={!!removing}
        title="Delete this link?"
        body={`"${removing?.label}" stops working for anyone who has it. Nobody has applied through it.`}
        confirmLabel="Delete link"
        danger
        busy={remove.isPending}
        onConfirm={() => removing && remove.mutate(removing)}
        onClose={() => setRemoving(null)}
      />
    </Card>
  );
}

function LinkModal({ open, link, onClose }: { open: boolean; link: ApplyLink | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const users = useRecruitUsers();
  const positions = usePositions();
  const departments = useQuery({ queryKey: ['org', 'departments'], queryFn: orgApi.departments, staleTime: 60_000, enabled: open });
  const form = useQuery({ queryKey: ['recruitment', 'apply', 'form'], queryFn: applyApi.form, enabled: open });
  const [f, setF] = useState({ label: '', positionApplied: '', departmentId: '', source: '', ownerRecruiterId: '', expiresOn: '' });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((s) => ({ ...s, [k]: e.target.value }));

  useEffect(() => {
    if (!open) return;
    setF({
      label: link?.label ?? '',
      positionApplied: link?.positionApplied ?? '',
      departmentId: link?.departmentId ? String(link.departmentId) : '',
      source: link?.source ?? '',
      ownerRecruiterId: link ? (link.ownerRecruiterId ? String(link.ownerRecruiterId) : '') : user ? String(user.userId) : '',
      expiresOn: link?.expiresOn ?? '',
    });
  }, [open, link, user]);

  const save = useMutation({
    mutationFn: () => {
      const body = {
        label: f.label.trim() || f.positionApplied.trim() || 'General applications',
        positionApplied: f.positionApplied.trim() || null,
        departmentId: f.departmentId ? Number(f.departmentId) : null,
        source: f.source.trim() || null,
        ownerRecruiterId: f.ownerRecruiterId ? Number(f.ownerRecruiterId) : null,
        expiresOn: f.expiresOn || null,
      };
      return link ? applyApi.updateLink(link.id, body) : applyApi.createLink(body);
    },
    onSuccess: (saved) => {
      void qc.invalidateQueries({ queryKey: LINKS_KEY });
      onClose();
      if (link) toast('Link saved');
      else void copy(applyUrl(saved), 'Link made and copied. Paste it to the applicant');
    },
  });
  const listed = form.data?.form.positions ?? [];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={link ? 'Edit link' : 'New application link'}
      description={link ? 'The address of the link stays the same' : 'Everyone who opens the link sees the same form'}
      footer={
        <>
          <button className="btn-secondary" onClick={onClose} disabled={save.isPending}>
            Cancel
          </button>
          <button className="btn-primary" onClick={() => save.mutate()} disabled={save.isPending}>
            {link ? 'Save' : 'Make link'}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <FormError message={save.error?.message} />
        <Field
          label="Job this link is for"
          hint={
            listed.length
              ? `Leave empty and the applicant chooses from: ${listed.join(', ')}`
              : 'Leave empty and the applicant types the job. To offer a list of jobs instead, add them under The form'
          }
        >
          <input className="input" list="apply-link-positions" value={f.positionApplied} onChange={set('positionApplied')} maxLength={120} placeholder="e.g. Customer support agent" autoFocus />
          <datalist id="apply-link-positions">
            {(positions.data ?? []).map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
        </Field>
        <Field label="Name of the link" hint="Only you see it, to tell links apart: e.g. Facebook post, Walk-in desk">
          <input className="input" value={f.label} onChange={set('label')} maxLength={80} placeholder={f.positionApplied.trim() || 'General applications'} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Department">
            <select className="input" value={f.departmentId} onChange={set('departmentId')}>
              <option value="">Not set</option>
              {(departments.data ?? [])
                .filter((d) => d.active || String(d.id) === f.departmentId)
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
            </select>
          </Field>
          <Field label="Owner" hint="Gets each application">
            <select className="input" value={f.ownerRecruiterId} onChange={set('ownerRecruiterId')}>
              <option value="">Unassigned</option>
              {(users.data ?? []).map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Source" hint="Saved on each candidate, e.g. Facebook">
            <input className="input" value={f.source} onChange={set('source')} maxLength={80} placeholder="Application link" />
          </Field>
          <Field label="Open until" hint="Empty = until you close it">
            <input type="date" className="input" value={f.expiresOn} onChange={set('expiresOn')} />
          </Field>
        </div>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* What came in                                                         */
/* ------------------------------------------------------------------ */

function knownAs(s: Submission): Array<{ tone: 'bad' | 'warn' | 'neutral'; text: string; title: string }> {
  const out: Array<{ tone: 'bad' | 'warn' | 'neutral'; text: string; title: string }> = [];
  for (const e of s.employeeHere) {
    out.push({
      tone: e.status === 'inactive' ? 'warn' : 'bad',
      text: e.status === 'inactive' ? 'Worked here' : 'Works here',
      title: `${e.name}, SIP ${e.sipId}, joined ${date(e.dateOfJoining)}${e.leftOn ? `, left ${date(e.leftOn)}` : ''}`,
    });
  }
  for (const e of s.elsewhere) {
    out.push({
      tone: e.status === 'inactive' ? 'warn' : 'bad',
      text: `${e.status === 'inactive' ? 'Left' : 'At'} ${e.company}`,
      title: `Joined ${date(e.dateOfJoining)}${e.leftOn ? `, left ${date(e.leftOn)}` : ''}`,
    });
  }
  if (s.returning) out.push({ tone: 'neutral', text: 'Applied before', title: 'Was already a candidate when this form arrived' });
  return out;
}

function Submissions({ links }: { links: ApplyLink[] }) {
  const navigate = useNavigate();
  const [linkId, setLinkId] = useState('');
  const [only, setOnly] = useState<'all' | 'known'>('all');
  const q = useQuery({
    queryKey: ['recruitment', 'apply', 'submissions', linkId],
    queryFn: () => applyApi.submissions(linkId ? Number(linkId) : undefined),
  });
  const rows = useMemo(() => (q.data ?? []).filter((s) => only === 'all' || s.employeeHere.length + s.elsewhere.length > 0), [q.data, only]);

  return (
    <Card>
      <div className="flex flex-wrap items-center gap-3 px-5 py-4">
        <select className="input w-auto" value={linkId} onChange={(e) => setLinkId(e.target.value)} aria-label="Link">
          <option value="">All links</option>
          {links.map((l) => (
            <option key={l.id} value={l.id}>
              {l.label}
            </option>
          ))}
        </select>
        <Segmented
          value={only}
          onChange={setOnly}
          options={[
            { value: 'all', label: 'Everyone' },
            { value: 'known', label: 'Already on record' },
          ]}
        />
      </div>
      {q.isLoading ? (
        <div className="border-t border-line">
          <Loading inline label="Loading applications" />
        </div>
      ) : q.error ? (
        <ErrorState message={q.error.message} onRetry={() => q.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState
          bare
          title={only === 'known' ? 'Nobody here is already on record' : 'No applications yet'}
          hint={only === 'known' ? 'Applicants who are, or were, an employee here or at another company appear in this list.' : 'Applications sent through a link appear here and in the pipeline.'}
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="table">
            <thead>
              <tr>
                <th className="th">Applicant</th>
                <th className="th">Job</th>
                <th className="th">Known as</th>
                <th className="th">CV</th>
                <th className="th">Stage</th>
                <th className="th">Link</th>
                <th className="th text-right">Sent</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => {
                const flags = knownAs(s);
                return (
                  <tr key={s.applicationId} className="row-link" onClick={() => navigate(`/recruitment/candidates/${s.candidateId}`)}>
                    <td className="td">
                      <p className="font-medium">{s.name}</p>
                      <p className="text-xs text-ink-3">
                        <span className="num">{s.code}</span>
                        {s.phone && <span>, {s.phone}</span>}
                        {s.city && <span>, {s.city}</span>}
                      </p>
                    </td>
                    <td className="td">{s.positionApplied}</td>
                    <td className="td">
                      {flags.length === 0 ? (
                        <span className="text-ink-3">New</span>
                      ) : (
                        <span className="flex flex-wrap gap-1">
                          {flags.map((f, i) => (
                            <span key={i} title={f.title}>
                              <Tag tone={f.tone}>{f.text}</Tag>
                            </span>
                          ))}
                        </span>
                      )}
                    </td>
                    <td className="td text-ink-3">{s.hasCv ? <FileText {...ICON} aria-label="CV attached" /> : '—'}</td>
                    <td className="td text-ink-2">{s.status === 'rejected' || s.status === 'hired' ? <StatusTag value={s.status} /> : label(s.currentStage)}</td>
                    <td className="td text-ink-2">{s.linkLabel ?? '—'}</td>
                    <td className="td text-right text-ink-2">{relative(s.submittedAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

/* ------------------------------------------------------------------ */
/* The form                                                             */
/* ------------------------------------------------------------------ */

const MODES: Array<{ value: FieldMode; label: string }> = [
  { value: 'hidden', label: 'Not asked' },
  { value: 'optional', label: 'Optional' },
  { value: 'required', label: 'Required' },
];
const sameForm = (a: ApplyFormSettings, b: ApplyFormSettings) => JSON.stringify(a) === JSON.stringify(b);

/**
 * A logo from a designer is often print-size (10,000 px wide, many MB). The
 * browser scales it down before it is sent, so any size can be picked. When
 * the browser cannot read the image, the file goes up as it is and the server
 * decides.
 */
async function shrinkLogo(file: File): Promise<File> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1200 / bitmap.width, 480 / bitmap.height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    return blob ? new File([blob], 'logo.png', { type: 'image/png' }) : file;
  } catch {
    return file;
  }
}

/** The company logo: shown on the application page, the offer page and the signed offer letter. */
function LogoCard({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const pick = useRef<HTMLInputElement>(null);
  const key = ['recruitment', 'apply', 'logo'];
  const q = useQuery({ queryKey: key, queryFn: applyApi.logo });
  const done = (text: string) => (r: { logo: string | null }) => {
    qc.setQueryData(key, r);
    toast(text);
  };
  const fail = (e: unknown) => toast(e instanceof Error ? e.message : 'Could not save the logo', 'bad');
  const save = useMutation({ mutationFn: async (file: File) => applyApi.saveLogo(await shrinkLogo(file)), onSuccess: done('Logo saved. Links and new offer letters show it now'), onError: fail });
  const remove = useMutation({ mutationFn: applyApi.removeLogo, onSuccess: done('Logo removed'), onError: fail });
  const logo = q.data?.logo ?? null;
  const busy = save.isPending || remove.isPending;

  return (
    <Card>
      <CardHead title="Company logo" meta={`Shown for ${user?.companyName ?? 'this company'} on the application page, the offer page and the signed offer letter`} />
      <div className="flex flex-wrap items-center gap-4 px-5 pb-5">
        <div className="grid h-20 w-44 shrink-0 place-items-center rounded-lg border border-dashed border-line bg-raised p-2">
          {logo ? <img src={logo} alt="Company logo" className="max-h-full max-w-full object-contain" /> : <span className="text-xs text-ink-3">{q.isLoading ? 'Loading' : 'No logo yet'}</span>}
        </div>
        {canManage && (
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => pick.current?.click()}>
                <ImageUp {...ICON} size={14} />
                {save.isPending ? 'Saving' : logo ? 'Change logo' : 'Upload logo'}
              </button>
              {logo && (
                <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => remove.mutate()}>
                  <Trash2 {...ICON} size={14} />
                  Remove
                </button>
              )}
            </div>
            <p className="mt-2 text-xs text-ink-3">PNG, JPG or WebP, any size. A wide logo on a white or clear background looks best.</p>
            <input
              ref={pick}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) save.mutate(file);
              }}
            />
          </div>
        )}
      </div>
    </Card>
  );
}

function FormBuilder({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['recruitment', 'apply', 'form'], queryFn: applyApi.form });
  const [draft, setDraft] = useState<ApplyFormSettings | null>(null);
  const [position, setPosition] = useState('');
  const [preview, setPreview] = useState<ApplyValues>(EMPTY_VALUES);
  const [resetting, setResetting] = useState(false);

  useEffect(() => {
    if (q.data && !draft) setDraft(q.data.form);
  }, [q.data, draft]);

  const save = useMutation({
    mutationFn: (form: ApplyFormSettings) => applyApi.saveForm(form),
    onSuccess: (view) => {
      qc.setQueryData(['recruitment', 'apply', 'form'], view);
      setDraft(view.form);
      invalidateRecruitment(qc);
      toast('Form saved. Every link shows it now');
    },
  });

  if (q.isLoading || !draft) return q.error ? <ErrorState message={q.error.message} onRetry={() => q.refetch()} /> : <Loading />;
  const saved = q.data!.form;
  const dirty = !sameForm(draft, saved);
  const patch = (p: Partial<ApplyFormSettings>) => setDraft((d) => (d ? { ...d, ...p } : d));
  const setQuestion = (i: number, p: Partial<ApplyQuestion>) => patch({ questions: draft.questions.map((x, n) => (n === i ? { ...x, ...p } : x)) });
  const moveQuestion = (i: number, by: -1 | 1) => {
    const next = [...draft.questions];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    patch({ questions: next });
  };
  const addPosition = () => {
    const v = position.trim();
    if (!v) return;
    if (!draft.positions.some((p) => p.toLowerCase() === v.toLowerCase())) patch({ positions: [...draft.positions, v] });
    setPosition('');
  };

  return (
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,440px)]">
      <fieldset className="space-y-4" disabled={!canManage || save.isPending}>
        <LogoCard canManage={canManage} />
        <Card>
          <CardHead title="Words on the page" meta="What the applicant reads before, and after, filling in the form" />
          <div className="space-y-4 px-5 pb-5">
            <Field label="Title" required>
              <input className="input" value={draft.title} maxLength={120} onChange={(e) => patch({ title: e.target.value })} />
            </Field>
            <Field label="Opening lines">
              <textarea className="input" rows={3} value={draft.intro} maxLength={600} onChange={(e) => patch({ intro: e.target.value })} />
            </Field>
            <Field label="Thank-you message" required hint="Shown after the form is sent">
              <textarea className="input" rows={2} value={draft.thanks} maxLength={600} onChange={(e) => patch({ thanks: e.target.value })} />
            </Field>
            <Field label="Line the applicant must tick" hint="Empty = no tick box">
              <input className="input" value={draft.consent} maxLength={300} onChange={(e) => patch({ consent: e.target.value })} />
            </Field>
          </div>
        </Card>

        <Card>
          <CardHead title="Jobs to choose from" meta="For links not made for one job. Empty = the applicant types the job" />
          <div className="space-y-3 px-5 pb-5">
            {draft.positions.length > 0 && (
              <ul className="flex flex-wrap gap-2">
                {draft.positions.map((p) => (
                  <li key={p} className="inline-flex h-8 items-center gap-1 rounded-lg bg-raised pl-3 pr-1 text-sm">
                    {p}
                    <button type="button" className="icon-btn h-6 w-6" aria-label={`Remove ${p}`} onClick={() => patch({ positions: draft.positions.filter((x) => x !== p) })}>
                      <Trash2 {...ICON} size={13} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex gap-2">
              <input
                className="input"
                value={position}
                maxLength={80}
                placeholder="Add a job, e.g. Sales agent"
                aria-label="Job to add"
                onChange={(e) => setPosition(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addPosition();
                  }
                }}
              />
              <button type="button" className="btn-secondary" onClick={addPosition} disabled={!position.trim() || draft.positions.length >= 40}>
                Add
              </button>
            </div>
          </div>
        </Card>

        <Card>
          <CardHead title="Details to ask for" meta="Name and phone number are always asked" />
          <ul className="divide-y divide-line border-t border-line">
            {APPLY_FIELDS.map((k) => (
              <li key={k} className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5">
                <span className="text-sm">{FIELD_LABEL[k]}</span>
                <Segmented value={draft.fields[k]} onChange={(v) => patch({ fields: { ...draft.fields, [k]: v } })} options={MODES} />
              </li>
            ))}
          </ul>
        </Card>

        <Card>
          <CardHead
            title="Your own questions"
            meta={`${draft.questions.length} of ${MAX_QUESTIONS}. The answers show on the candidate's page`}
            actions={
              <button
                type="button"
                className="btn-ghost btn-sm"
                disabled={draft.questions.length >= MAX_QUESTIONS}
                onClick={() => patch({ questions: [...draft.questions, { label: '', type: 'text', options: [], required: false }] })}
              >
                <Plus {...ICON} /> Add question
              </button>
            }
          />
          {draft.questions.length === 0 ? (
            <p className="px-5 pb-5 text-sm text-ink-3">No questions. Add one to ask about experience, shift, expected salary and so on.</p>
          ) : (
            <ul className="divide-y divide-line border-t border-line">
              {draft.questions.map((qn, i) => (
                <li key={i} className="space-y-3 px-5 py-4">
                  <div className="flex items-start gap-2">
                    <span className="num mt-2 w-5 shrink-0 text-xs text-ink-3">{i + 1}</span>
                    <input
                      className="input"
                      value={qn.label}
                      maxLength={200}
                      placeholder="Type the question"
                      aria-label={`Question ${i + 1}`}
                      onChange={(e) => setQuestion(i, { label: e.target.value })}
                    />
                    <button type="button" className="icon-btn shrink-0" disabled={i === 0} onClick={() => moveQuestion(i, -1)} aria-label="Move up" title="Move up">
                      <ArrowUp {...ICON} />
                    </button>
                    <button type="button" className="icon-btn shrink-0" disabled={i === draft.questions.length - 1} onClick={() => moveQuestion(i, 1)} aria-label="Move down" title="Move down">
                      <ArrowDown {...ICON} />
                    </button>
                    <button type="button" className="icon-btn shrink-0" onClick={() => patch({ questions: draft.questions.filter((_, n) => n !== i) })} aria-label="Delete the question" title="Delete">
                      <Trash2 {...ICON} />
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 pl-7">
                    <select className="input w-auto" value={qn.type} aria-label="Kind of answer" onChange={(e) => setQuestion(i, { type: e.target.value as ApplyQuestion['type'] })}>
                      {QUESTION_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {QUESTION_TYPE_LABEL[t]}
                        </option>
                      ))}
                    </select>
                    <label className="flex items-center gap-2 text-sm text-ink-2">
                      <input type="checkbox" className="h-4 w-4 accent-brand" checked={qn.required} onChange={(e) => setQuestion(i, { required: e.target.checked })} />
                      Must be answered
                    </label>
                  </div>
                  {qn.type === 'choice' && (
                    <div className="pl-7">
                      <textarea
                        className="input"
                        rows={Math.max(2, qn.options.length + 1)}
                        value={qn.options.join('\n')}
                        placeholder={'One choice per line\nDay shift\nNight shift'}
                        aria-label="Choices, one per line"
                        onChange={(e) => setQuestion(i, { options: e.target.value.split('\n').slice(0, 20) })}
                      />
                      <p className="mt-1 text-xs text-ink-3">One choice per line, at least two</p>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>

        {canManage && (
          <div className="sticky bottom-4 z-10 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface px-4 py-3 shadow-float">
            <button type="button" className="btn-primary" disabled={!dirty} onClick={() => save.mutate({ ...draft, questions: draft.questions.map((x) => ({ ...x, options: x.options.map((o) => o.trim()).filter(Boolean) })) })}>
              Save form
            </button>
            <button type="button" className="btn-ghost" disabled={!dirty} onClick={() => setDraft(saved)}>
              Undo changes
            </button>
            <button type="button" className="btn-ghost ml-auto" disabled={sameForm(draft, q.data!.defaults)} onClick={() => setResetting(true)}>
              <RotateCcw {...ICON} size={14} /> Start again from the default form
            </button>
            <div className="basis-full empty:hidden">
              {save.error ? <FormError message={save.error.message} /> : dirty ? <p className="text-xs text-ink-3">Not saved yet. Links keep showing the old form until you save.</p> : null}
            </div>
          </div>
        )}
      </fieldset>

      <div className="xl:sticky xl:top-6">
        <p className="mb-2 text-xs text-ink-3">What the applicant sees. You can try it; nothing is sent.</p>
        <div className="max-h-[80vh] overflow-y-auto rounded-xl border border-line bg-bg p-3">
          <ApplyFormView
            form={{
              company: '',
              title: draft.title || 'Apply for a job',
              intro: draft.intro,
              position: null,
              positions: draft.positions,
              fields: draft.fields,
              questions: draft.questions.filter((x) => x.label.trim()).map((x) => ({ ...x, options: x.options.map((o) => o.trim()).filter(Boolean) })),
              consent: draft.consent,
              maxUploadMb: 10,
              cities: [],
            }}
            values={preview}
            onChange={(p) => setPreview((v) => ({ ...v, ...p }))}
            cv={null}
            onCv={() => undefined}
          />
        </div>
      </div>

      <ConfirmModal
        open={resetting}
        title="Start again from the default form?"
        body="The words, the details asked and your questions go back to the form the system started with. Nothing changes for applicants until you save."
        confirmLabel="Use the default form"
        onConfirm={() => {
          setDraft(q.data!.defaults);
          setResetting(false);
        }}
        onClose={() => setResetting(false)}
      />
    </div>
  );
}
