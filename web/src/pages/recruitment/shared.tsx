/**
 * Pieces the recruitment pages share: lookups, the stage strip, and the
 * action modals (move stage, reject, schedule interview, record outcome,
 * log contact, hire).
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import {
  BOARD_STAGES,
  CHANNEL_LABEL,
  CRITERIA,
  DECISION_LABEL,
  DECISION_STATUSES,
  NEXT_STEPS,
  NEXT_STEP_LABEL,
  LIVE_STAGES,
  MODE_LABEL,
  STRIP_STAGES,
  orgApi,
  recruitmentApi,
  type Application,
  type Channel,
  type DecisionStatus,
  type Evaluation,
  type NextStep,
  type Direction,
  type HireInput,
  type Interview,
  type Mode,
  type Outcome,
  type Stage,
} from '../../api/recruitment';
import { ApiError } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { cnicInput, date, initials, label, money, todayISO } from '../../lib/format';
import { MessageBox, hireMessage, interviewMessage, type Message } from './messages';
import { Field, FormError, Modal, Segmented, SipId, toast } from '../../components/ui';
import { ElsewhereAlert, ElsewhereCheck, type ElsewhereRecord } from '../../components/Elsewhere';
import { PickOrType, useSaveToList } from '../../components/PickOrType';

/* ------------------------------------------------------------------ */
/* Lookups and cache                                                    */
/* ------------------------------------------------------------------ */

export function useRecruitUsers() {
  return useQuery({ queryKey: ['recruitment', 'users'], queryFn: recruitmentApi.users, staleTime: 5 * 60_000 });
}

export function usePositions() {
  return useQuery({ queryKey: ['recruitment', 'positions'], queryFn: recruitmentApi.positions, staleTime: 60_000 });
}

/** After any recruitment write: refresh the module and the sidebar counts. */
export function invalidateRecruitment(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: ['recruitment'] });
  void qc.invalidateQueries({ queryKey: ['nav-counts'] });
}

export function OwnerInitials({ name }: { name: string | null }) {
  if (!name) return <span className="text-xs text-ink-3">—</span>;
  return (
    <span
      title={name}
      className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-raised text-[11px] font-medium text-ink-2"
      aria-label={`Owner ${name}`}
    >
      {initials(name) || '?'}
    </span>
  );
}

/** Stage as a tag: closed outcomes take their status tone, open stages stay neutral. */
export function stageText(stage: Stage | null | undefined): string {
  return stage ? label(stage) : '—';
}

/** datetime-local value (local time) → ISO string */
function localToISO(v: string): string {
  return new Date(v).toISOString();
}

function nowLocal(offsetHours = 0): string {
  const d = new Date(Date.now() + offsetHours * 3600_000);
  d.setMinutes(0, 0, 0);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function Busy({ on }: { on: boolean }) {
  return on ? <Loader2 size={16} strokeWidth={1.5} className="animate-spin" /> : null;
}

function Footer({ onClose, busy, submit, danger, form }: { onClose: () => void; busy: boolean; submit: string; danger?: boolean; form: string }) {
  return (
    <>
      <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
        Cancel
      </button>
      <button type="submit" form={form} className={danger ? 'btn-danger' : 'btn-primary'} disabled={busy}>
        <Busy on={busy} />
        {submit}
      </button>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Stage strip                                                          */
/* ------------------------------------------------------------------ */

/** The pipeline as a quiet stepper; the current stage is the one brand mark. */
export function StageStrip({ stage, status }: { stage: Stage; status: string }) {
  const branch = stage === 'offer_rejected';
  const at = branch ? STRIP_STAGES.indexOf('offer_accepted') : STRIP_STAGES.indexOf(stage);
  const rejected = status === 'rejected';
  return (
    <ol className="flex gap-1" aria-label="Pipeline progress">
      {STRIP_STAGES.map((s, i) => {
        const current = i === at;
        const done = i < at;
        const bar = current ? (rejected ? 'bg-bad' : 'bg-brand') : done ? 'bg-ink/30' : 'bg-raised';
        const text = current ? (branch ? 'Offer rejected' : label(s)) : label(s);
        return (
          <li key={s} className="min-w-0 flex-1" title={text}>
            <div className={`h-1 rounded-full ${bar}`} />
            <p className={`mt-1.5 hidden truncate text-[11px] lg:block ${current ? 'font-medium text-ink' : 'text-ink-3'}`}>{text}</p>
          </li>
        );
      })}
    </ol>
  );
}

/* ------------------------------------------------------------------ */
/* Move stage                                                           */
/* ------------------------------------------------------------------ */

export function MoveStageModal({
  open,
  onClose,
  application,
  candidateName,
}: {
  open: boolean;
  onClose: () => void;
  application: Application | null;
  candidateName: string;
}) {
  const qc = useQueryClient();
  const [stage, setStage] = useState<Stage>('interview_scheduled');
  const [note, setNote] = useState('');
  const hired = application?.status === 'hired';
  const options = useMemo<Stage[]>(
    () => (hired ? ['onboarding'] : LIVE_STAGES.filter((s) => s !== 'hired' && s !== 'onboarding')),
    [hired],
  );

  useEffect(() => {
    if (!open || !application) return;
    const idx = BOARD_STAGES.indexOf(application.currentStage);
    const next = hired ? 'onboarding' : idx >= 0 && idx < BOARD_STAGES.length - 1 ? BOARD_STAGES[idx + 1] : application.currentStage;
    setStage(next);
    setNote('');
  }, [open, application, hired]);

  const m = useMutation({
    mutationFn: () => recruitmentApi.moveStage(application!.id, { stage, note: note || null, fromStage: application!.currentStage }),
    onSuccess: () => {
      invalidateRecruitment(qc);
      toast(`Moved ${candidateName} to ${label(stage)}`);
      onClose();
    },
  });

  return (
    <Modal open={open} onClose={onClose} title="Move stage" footer={<Footer onClose={onClose} busy={m.isPending} submit="Move" form="move-stage" />}>
      <form
        id="move-stage"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          m.mutate();
        }}
      >
        {application?.status === 'rejected' && (
          <p className="text-sm text-ink-2">This application is rejected. Moving it reopens it at the chosen stage.</p>
        )}
        <Field label="Stage" required hint={hired ? undefined : 'Use Hire to move a candidate to Hired'}>
          <select className="input" value={stage} onChange={(e) => setStage(e.target.value as Stage)}>
            {options.map((s) => (
              <option key={s} value={s}>
                {label(s)}
                {application?.currentStage === s ? ' (current)' : ''}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Note">
          <textarea className="input" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why it moved, optional" />
        </Field>
        <FormError message={m.error?.message} />
      </form>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Reject                                                               */
/* ------------------------------------------------------------------ */

export function RejectModal({
  open,
  onClose,
  application,
  candidateName,
}: {
  open: boolean;
  onClose: () => void;
  application: Application | null;
  candidateName: string;
}) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const saver = useSaveToList('rejectReasons');
  useEffect(() => {
    if (open) setReason('');
  }, [open]);
  const m = useMutation({
    mutationFn: () => recruitmentApi.reject(application!.id, reason.trim() || null),
    onSuccess: () => {
      saver.commit(reason);
      invalidateRecruitment(qc);
      toast(`Rejected ${candidateName}`);
      onClose();
    },
  });
  return (
    <Modal open={open} onClose={onClose} title={`Reject ${candidateName}`} footer={<Footer onClose={onClose} busy={m.isPending} submit="Reject" danger form="reject" />}>
      <form
        id="reject"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          m.mutate();
        }}
      >
        <p className="text-sm text-ink-2">
          The application for {application?.positionApplied} closes at {stageText(application?.currentStage)} and leaves the pipeline. You can reopen it later
          by moving its stage.
        </p>
        <PickOrType
          list="rejectReasons"
          label="Reason"
          hint="Optional, kept in the stage history"
          placeholder="No reason given"
          otherPlaceholder="Type the reason"
          multiline
          maxLength={1000}
          value={reason}
          onChange={setReason}
          saver={saver}
        />
        <FormError message={m.error?.message} />
      </form>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Interviews                                                           */
/* ------------------------------------------------------------------ */

function InterviewerPicker({ value, onChange }: { value: number[]; onChange: (ids: number[]) => void }) {
  const users = useRecruitUsers();
  if (users.isLoading) return <p className="text-sm text-ink-3">Loading people</p>;
  if (users.error) return <p className="text-sm text-bad">{users.error.message}</p>;
  return (
    <div className="max-h-44 overflow-y-auto rounded-lg border border-line">
      {(users.data ?? []).map((u) => (
        <label key={u.id} className="flex cursor-pointer items-center gap-3 border-b border-line px-3 py-2 text-sm last:border-b-0 hover:bg-bg">
          <input
            type="checkbox"
            className="accent-brand"
            checked={value.includes(u.id)}
            onChange={(e) => onChange(e.target.checked ? [...value, u.id] : value.filter((x) => x !== u.id))}
          />
          <span className="min-w-0 flex-1 truncate">{u.name}</span>
          <span className="truncate text-xs text-ink-3">{u.recruiter ? 'Recruitment' : u.email}</span>
        </label>
      ))}
    </div>
  );
}

export function ScheduleInterviewModal({
  open,
  onClose,
  applications,
  defaultApplicationId,
  candidateName,
  candidatePhone,
}: {
  open: boolean;
  onClose: () => void;
  applications: Application[];
  defaultApplicationId?: number;
  candidateName: string;
  candidatePhone?: string | null;
}) {
  const qc = useQueryClient();
  const { user } = useAuth();
  /** set once scheduled: the message to send the candidate */
  const [done, setDone] = useState<Message | null>(null);
  const [applicationId, setApplicationId] = useState<number>(0);
  const [when, setWhen] = useState('');
  const [mode, setMode] = useState<Mode>('online');
  const [ids, setIds] = useState<number[]>([]);
  useEffect(() => {
    if (!open) return;
    setApplicationId(defaultApplicationId ?? applications[0]?.id ?? 0);
    setWhen(nowLocal(24));
    setMode('online');
    setIds([]);
    setDone(null);
    // only when the dialog opens: a refetch behind it must not wipe what was typed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const m = useMutation({
    mutationFn: () => {
      if (!when) throw new Error('Pick a date and time');
      if (ids.length === 0) throw new Error('Pick at least one interviewer');
      return recruitmentApi.scheduleInterview({ applicationId, scheduledAt: localToISO(when), mode, interviewerIds: ids });
    },
    onSuccess: (r) => {
      invalidateRecruitment(qc);
      toast(`Interview scheduled with ${candidateName}`);
      setDone(
        interviewMessage({
          name: candidateName,
          position: applications.find((a) => a.id === applicationId)?.positionApplied ?? null,
          company: user?.companyName ?? 'our company',
          scheduledAt: r.interview.scheduledAt,
          mode: r.interview.mode,
        }),
      );
    },
  });

  if (done) {
    return (
      <Modal
        open={open}
        onClose={onClose}
        title="Interview scheduled"
        description={`Send ${candidateName} the time. The interviewers have been notified`}
        footer={
          <button className="btn-secondary" onClick={onClose}>
            Done
          </button>
        }
      >
        <MessageBox text={done} phone={candidatePhone} />
      </Modal>
    );
  }

  return (
    <Modal open={open} onClose={onClose} title="Schedule interview" footer={<Footer onClose={onClose} busy={m.isPending} submit="Schedule" form="schedule" />}>
      <form
        id="schedule"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          m.mutate();
        }}
      >
        {applications.length > 1 && (
          <Field label="Application" required>
            <select className="input" value={applicationId} onChange={(e) => setApplicationId(Number(e.target.value))}>
              {applications.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.positionApplied} · {label(a.currentStage)}
                </option>
              ))}
            </select>
          </Field>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Date and time" required>
            <input type="datetime-local" className="input" value={when} onChange={(e) => setWhen(e.target.value)} required />
          </Field>
          <Field label="Mode" required>
            <select className="input" value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
              {(Object.keys(MODE_LABEL) as Mode[]).map((k) => (
                <option key={k} value={k}>
                  {MODE_LABEL[k]}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="Interviewers" required hint="They get a notification">
          <InterviewerPicker value={ids} onChange={setIds} />
        </Field>
        <FormError message={m.error?.message} />
      </form>
    </Modal>
  );
}

/** Five buttons, 1 to 5; pressing the chosen one again clears it. */
function Score({ label: text, value, onChange }: { label: string; value: number | undefined; onChange: (v: number | undefined) => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 py-2">
      <span className="text-sm">{text}</span>
      <span className="flex gap-1" role="radiogroup" aria-label={text}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={value === n}
            onClick={() => onChange(value === n ? undefined : n)}
            className={`num h-8 w-8 rounded-lg border text-sm transition-colors ${
              value === n ? 'border-brand bg-brand text-white' : 'border-line bg-surface text-ink-2 hover:bg-raised'
            }`}
          >
            {n}
          </button>
        ))}
      </span>
    </div>
  );
}

const OUTCOME_OF: Record<DecisionStatus, Outcome> = { selected: 'positive', shortlisted: 'positive', under_review: 'neutral', on_hold: 'neutral', rejected: 'negative' };

/**
 * The interviewer's form: the evaluation (scores, strengths, concerns,
 * remarks) and the recruitment decision. Selected makes the offer at the
 * proposed salary; Rejected closes the application; HR is told of both.
 */
export function OutcomeModal({ open, onClose, interview, candidateName }: { open: boolean; onClose: () => void; interview: Interview | null; candidateName: string }) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const [scores, setScores] = useState<Evaluation['scores']>({});
  const [rating, setRating] = useState<number | undefined>();
  const [strengths, setStrengths] = useState('');
  const [concerns, setConcerns] = useState('');
  const [remarks, setRemarks] = useState('');
  const [status, setStatus] = useState<DecisionStatus>('under_review');
  const [decidedOn, setDecidedOn] = useState('');
  const [reason, setReason] = useState('');
  const [amount, setAmount] = useState('');
  const [joining, setJoining] = useState('');
  const [trainingStart, setTrainingStart] = useState('');
  const [trainingEnd, setTrainingEnd] = useState('');
  const [stipend, setStipend] = useState('');
  const [nextStep, setNextStep] = useState<NextStep | ''>('');
  // an offer can be made while the application is still before Offer accepted
  const canOffer = !!interview?.stage && ['application_received', 'interview_scheduled', 'interview_completed', 'offer_made'].includes(interview.stage);

  useEffect(() => {
    if (!open || !interview) return;
    const d = interview.decision;
    setScores(interview.evaluation?.scores ?? {});
    setRating(interview.rating ?? undefined);
    setStrengths(interview.evaluation?.strengths ?? '');
    setConcerns(interview.evaluation?.concerns ?? '');
    setRemarks(interview.feedbackNotes ?? '');
    setStatus(d?.status ?? 'under_review');
    setDecidedOn(d?.date ?? todayISO());
    setReason(d?.reason ?? '');
    setAmount(d?.proposedSalary ? money(d.proposedSalary) : '');
    setJoining(d?.joiningDate ?? '');
    setTrainingStart(d?.trainingStart ?? '');
    setTrainingEnd(d?.trainingEnd ?? '');
    setStipend(d?.stipend ? money(d.stipend) : '');
    setNextStep(d?.nextStep ?? '');
  }, [open, interview]);

  const given = CRITERIA.map((c) => scores[c.key]).filter((n): n is number => typeof n === 'number');
  const average = given.length ? Math.round(given.reduce((a, b) => a + b, 0) / given.length) : undefined;
  const selected = status === 'selected';
  const rejected = status === 'rejected';

  const m = useMutation({
    mutationFn: () => {
      const n = Number(amount.replace(/[^\d]/g, ''));
      if (selected && !canOffer) throw new Error('This application is already past the offer; the decision cannot be Selected again');
      if (selected && !n) throw new Error('Enter the proposed salary');
      if (rejected && !reason.trim()) throw new Error('Write the reason for rejecting');
      const st = Number(stipend.replace(/[^\d]/g, ''));
      if (selected && trainingEnd && !trainingStart) throw new Error('Enter the training start date as well');
      if (selected && st && !trainingStart) throw new Error('Enter the training dates the stipend is paid for');
      if (selected && st > n) throw new Error('The training stipend is higher than the salary');
      if (selected && trainingStart && trainingEnd && trainingEnd < trainingStart) throw new Error('The training cannot end before it starts');
      return recruitmentApi.updateInterview(interview!.id, {
        outcome: OUTCOME_OF[status],
        rating: rating ?? average ?? null,
        feedbackNotes: remarks.trim() || null,
        followupAction: nextStep ? NEXT_STEP_LABEL[nextStep] : null,
        evaluation: { scores, strengths: strengths.trim() || null, concerns: concerns.trim() || null },
        decision: {
          status,
          date: decidedOn || null,
          reason: reason.trim() || null,
          proposedSalary: selected ? n : null,
          joiningDate: selected ? joining || null : null,
          trainingStart: selected ? trainingStart || null : null,
          trainingEnd: selected && trainingStart ? trainingEnd || null : null,
          stipend: selected && trainingStart && st ? st : null,
          nextStep: nextStep || null,
        },
      });
    },
    onSuccess: (r) => {
      invalidateRecruitment(qc);
      toast(
        selected && r.application.offer
          ? `Selected at PKR ${money(r.application.offer.amount)}. HR can send ${candidateName} the offer now`
          : rejected
            ? `${candidateName} rejected. HR has been told to let them know`
            : 'Evaluation saved',
      );
      onClose();
    },
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title={`Interview evaluation · ${candidateName}`}
      description={interview?.positionApplied ?? undefined}
      footer={<Footer onClose={onClose} busy={m.isPending} submit="Save evaluation" form="outcome" />}
    >
      <form
        id="outcome"
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault();
          m.mutate();
        }}
      >
        <section>
          <h3 className="text-sm font-medium">Interview evaluation</h3>
          <p className="text-xs text-ink-3">Score each from 1 (poor) to 5 (excellent)</p>
          <div className="mt-2 divide-y divide-line border-y border-line">
            {CRITERIA.map((c) => (
              <Score key={c.key} label={c.label} value={scores[c.key]} onChange={(v) => setScores((s) => ({ ...s, [c.key]: v }))} />
            ))}
            <div className="bg-bg px-2">
              <Score label={`Overall rating${rating === undefined && average ? ` (average ${average})` : ''}`} value={rating ?? average} onChange={setRating} />
            </div>
          </div>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field label="Strengths">
              <textarea className="input" rows={3} maxLength={2000} value={strengths} onChange={(e) => setStrengths(e.target.value)} />
            </Field>
            <Field label="Concerns or skill gaps">
              <textarea className="input" rows={3} maxLength={2000} value={concerns} onChange={(e) => setConcerns(e.target.value)} />
            </Field>
          </div>
          <Field label="Interviewer remarks" className="mt-4">
            <textarea className="input" rows={3} maxLength={4000} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
          </Field>
        </section>

        <section className="border-t border-line pt-5">
          <h3 className="text-sm font-medium">Recruitment decision</h3>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <Field label="Status" required>
              <select className="input" value={status} onChange={(e) => setStatus(e.target.value as DecisionStatus)}>
                {DECISION_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {DECISION_LABEL[s]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Decision date">
              <input type="date" className="input" value={decidedOn} max={todayISO()} onChange={(e) => setDecidedOn(e.target.value)} />
            </Field>
            {selected && (
              <>
                <Field label="Proposed salary, PKR a month" required>
                  <input className="input num" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d,]/g, ''))} placeholder="45,000" />
                </Field>
                <Field label="Joining date" hint="Optional">
                  <input type="date" className="input" value={joining} onChange={(e) => setJoining(e.target.value)} />
                </Field>
                <Field label="Training starts" hint="Optional">
                  <input type="date" className="input" value={trainingStart} onChange={(e) => setTrainingStart(e.target.value)} />
                </Field>
                <Field label="Training ends" hint="Optional">
                  <input type="date" className="input" value={trainingEnd} min={trainingStart || undefined} onChange={(e) => setTrainingEnd(e.target.value)} />
                </Field>
                <Field label="Stipend during training, PKR a month" hint="Optional. Paid in place of the salary for the training days" className="sm:col-span-2">
                  <input className="input num" inputMode="numeric" value={stipend} onChange={(e) => setStipend(e.target.value.replace(/[^\d,]/g, ''))} placeholder="15,000" />
                </Field>
              </>
            )}
            <Field label={rejected ? 'Reason for rejection' : selected ? 'Reason for selection' : 'Reason'} required={rejected} hint="For HR only, not sent to the candidate" className="sm:col-span-2">
              <textarea className="input" rows={2} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
            </Field>
            <Field label="Next step">
              <select className="input" value={nextStep} onChange={(e) => setNextStep(e.target.value as NextStep | '')}>
                <option value="">None</option>
                {NEXT_STEPS.map((s) => (
                  <option key={s} value={s}>
                    {NEXT_STEP_LABEL[s]}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Decision made by">
              <input className="input" value={interview?.decision?.byName ?? user?.name ?? ''} readOnly disabled />
            </Field>
          </div>
          <p className="mt-3 text-xs text-ink-3">
            {selected
              ? 'Saving moves the application to Offer made at this salary. HR then sends the candidate the offer link to sign.'
              : rejected
                ? 'Saving closes the application as rejected. HR is told and sends the candidate the message; the candidate gets no link.'
                : interview?.stage === 'interview_scheduled' && !interview.outcome
                  ? 'Saving moves the application to Interview completed. You can come back and decide later.'
                  : 'You can come back and change the decision later.'}
          </p>
        </section>
        <FormError message={m.error?.message} />
      </form>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Communication log                                                    */
/* ------------------------------------------------------------------ */

export function LogContactModal({
  open,
  onClose,
  candidateId,
  candidateName,
  applications,
}: {
  open: boolean;
  onClose: () => void;
  candidateId: number;
  candidateName: string;
  applications: Application[];
}) {
  const qc = useQueryClient();
  const openApps = applications.filter((a) => a.status !== 'rejected' && a.status !== 'hired');
  const [channel, setChannel] = useState<Channel>('call');
  const [direction, setDirection] = useState<Direction>('outbound');
  const [subject, setSubject] = useState('');
  const [summary, setSummary] = useState('');
  const [when, setWhen] = useState('');
  const [followup, setFollowup] = useState('');
  const [applicationId, setApplicationId] = useState<number | undefined>();
  useEffect(() => {
    if (!open) return;
    const first = openApps[0];
    setChannel('call');
    setDirection('outbound');
    setSubject('');
    setSummary('');
    setWhen(nowLocal());
    setApplicationId(first?.id);
    setFollowup(first?.nextFollowupDate && first.nextFollowupDate > todayISO() ? first.nextFollowupDate : '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const m = useMutation({
    mutationFn: () =>
      recruitmentApi.logContact(candidateId, {
        channel,
        direction,
        subject: subject || null,
        summary: summary || null,
        occurredAt: when ? localToISO(when) : undefined,
        nextFollowupDate: applicationId ? followup || null : undefined,
        applicationId,
      }),
    onSuccess: () => {
      invalidateRecruitment(qc);
      toast('Contact logged');
      onClose();
    },
  });

  return (
    <Modal open={open} onClose={onClose} title={`Log contact · ${candidateName}`} footer={<Footer onClose={onClose} busy={m.isPending} submit="Log contact" form="log-contact" />}>
      <form
        id="log-contact"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          m.mutate();
        }}
      >
        <div className="flex flex-wrap gap-3">
          <Segmented<Channel>
            value={channel}
            onChange={setChannel}
            options={(Object.keys(CHANNEL_LABEL) as Channel[]).map((c) => ({ value: c, label: CHANNEL_LABEL[c] }))}
          />
          <Segmented<Direction>
            value={direction}
            onChange={setDirection}
            options={[
              { value: 'outbound', label: 'Outbound' },
              { value: 'inbound', label: 'Inbound' },
            ]}
          />
        </div>
        <Field label="Subject">
          <input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} />
        </Field>
        <Field label="Summary">
          <textarea className="input" rows={3} value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="What was said and agreed" />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="When">
            <input type="datetime-local" className="input" value={when} onChange={(e) => setWhen(e.target.value)} />
          </Field>
          <Field label="Next follow-up" hint={openApps.length ? 'Blank clears the reminder' : 'No open application to remind on'}>
            <input type="date" className="input" min={todayISO()} value={followup} onChange={(e) => setFollowup(e.target.value)} disabled={!openApps.length} />
          </Field>
        </div>
        {openApps.length > 1 && (
          <Field label="Follow-up for">
            <select className="input" value={applicationId} onChange={(e) => setApplicationId(Number(e.target.value))}>
              {openApps.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.positionApplied}
                </option>
              ))}
            </select>
          </Field>
        )}
        <FormError message={m.error?.message} />
      </form>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Hire                                                                 */
/* ------------------------------------------------------------------ */

export function HireModal({
  open,
  onClose,
  application,
  candidateName,
  candidateCnic,
  candidatePhone,
  elsewhere,
  candidateId,
}: {
  open: boolean;
  onClose: () => void;
  application: Application | null;
  candidateName: string;
  candidateCnic: string | null;
  candidatePhone?: string | null;
  /** the candidate's records at other companies, shown again before hiring */
  elsewhere?: ElsewhereRecord[];
  /** lets the full record at another company be opened from here */
  candidateId?: number;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { user } = useAuth();
  const depts = useQuery({ queryKey: ['recruitment', 'org', 'departments'], queryFn: orgApi.departments, enabled: open });
  const desigs = useQuery({ queryKey: ['recruitment', 'org', 'designations'], queryFn: orgApi.designations, enabled: open });
  const people = useQuery({ queryKey: ['recruitment', 'org', 'people'], queryFn: () => orgApi.people(), enabled: open });
  const [f, setF] = useState<HireInput>({ dateOfJoining: '', departmentId: 0, designationId: 0, employmentStatus: 'probation', managerSipId: '', cnic: '' });
  const [done, setDone] = useState<string | null>(null);
  const fromOffer = application?.currentStage === 'offer_made';
  const [confirm, setConfirm] = useState(false);

  useEffect(() => {
    if (!open) return;
    setF({
      dateOfJoining: application?.offer?.joiningDate ?? todayISO(),
      departmentId: application?.departmentId ?? 0,
      designationId: 0,
      employmentStatus: 'probation',
      managerSipId: '',
      cnic: candidateCnic && !candidateCnic.includes('*') ? candidateCnic : '',
    });
    setConfirm(false);
    setDone(null);
  }, [open, application, candidateCnic]);

  const designations = (desigs.data ?? []).filter((d) => d.active && (!f.departmentId || d.departmentId === f.departmentId || d.departmentId == null));
  const set = <K extends keyof HireInput>(k: K, v: HireInput[K]) => setF((x) => ({ ...x, [k]: v }));

  const m = useMutation({
    mutationFn: () => {
      if (!f.departmentId) throw new Error('Pick a department');
      if (!f.designationId) throw new Error('Pick a designation');
      if (fromOffer && !confirm) throw new Error('Confirm that the offer was accepted');
      return recruitmentApi.hire(application!.id, {
        ...f,
        managerSipId: f.managerSipId || null,
        cnic: f.cnic || null,
        confirm: fromOffer ? confirm : undefined,
      });
    },
    onSuccess: (r) => {
      invalidateRecruitment(qc);
      void qc.invalidateQueries({ queryKey: ['employees'] });
      toast(`${candidateName} hired as SIP ${r.sipId}`);
      setDone(r.sipId);
    },
  });

  if (done) {
    return (
      <Modal
        open={open}
        onClose={onClose}
        title="Hired"
        footer={
          <>
            <button className="btn-secondary" onClick={onClose}>
              Close
            </button>
            <button className="btn-primary" onClick={() => navigate(`/employees/${done}`)}>
              Open employee profile
            </button>
          </>
        }
      >
        <div className="space-y-3 text-sm text-ink-2">
          <p className="flex flex-wrap items-center gap-2">
            <span className="text-ink">{candidateName}</span> is now an employee <SipId id={done} to={`/employees/${done}`} />
          </p>
          <p>The CNIC photos and the offer letter signed online go onto the record by themselves. The record stays pending only while one of them is missing. HR has been notified.</p>
          <MessageBox
            label="Welcome message to send"
            phone={candidatePhone}
            text={hireMessage({
              name: candidateName,
              company: user?.companyName ?? 'our company',
              designation: (desigs.data ?? []).find((d) => d.id === f.designationId)?.title ?? null,
              joiningDate: f.dateOfJoining,
            })}
          />
        </div>
      </Modal>
    );
  }

  return (
    <Modal open={open} onClose={onClose} title={`Hire ${candidateName}`} footer={<Footer onClose={onClose} busy={m.isPending} submit="Hire" form="hire" />}>
      <form
        id="hire"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          m.mutate();
        }}
      >
        <p className="text-sm text-ink-2">
          Creates the employee record with a new SIP ID. Name, contact and address carry over from the candidate.
        </p>
        <ElsewhereAlert records={elsewhere} subject={candidateId ? { candidateId } : undefined} />
        <ElsewhereCheck cnic={f.cnic} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Joining date" required>
            <input type="date" className="input" value={f.dateOfJoining} onChange={(e) => set('dateOfJoining', e.target.value)} required />
          </Field>
          <Field label="Employment status" required>
            <select className="input" value={f.employmentStatus} onChange={(e) => set('employmentStatus', e.target.value as HireInput['employmentStatus'])}>
              <option value="probation">Probation</option>
              <option value="contractual">Contractual</option>
              <option value="permanent">Permanent</option>
            </select>
          </Field>
          <Field label="Department" required>
            <select
              className="input"
              value={f.departmentId || ''}
              onChange={(e) => setF((x) => ({ ...x, departmentId: Number(e.target.value), designationId: 0 }))}
            >
              <option value="">Select</option>
              {(depts.data ?? [])
                .filter((d) => d.active)
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
            </select>
          </Field>
          <Field label="Designation" required>
            <select className="input" value={f.designationId || ''} onChange={(e) => set('designationId', Number(e.target.value))}>
              <option value="">Select</option>
              {designations.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Manager">
            <select className="input" value={f.managerSipId ?? ''} onChange={(e) => set('managerSipId', e.target.value)}>
              <option value="">No manager</option>
              {(people.data ?? []).map((p) => (
                <option key={p.sipId} value={p.sipId}>
                  {p.name} · {p.sipId}
                </option>
              ))}
            </select>
          </Field>
          <Field label="CNIC" hint="Optional now, needed to activate">
            <input className="input num" inputMode="numeric" maxLength={15} value={f.cnic ?? ''} onChange={(e) => set('cnic', cnicInput(e.target.value))} placeholder="35202-1234567-1" />
          </Field>
        </div>
        {fromOffer && (
          <label className="flex items-start gap-2 text-sm text-ink-2">
            <input type="checkbox" className="mt-0.5 accent-brand" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
            The offer is still at Offer made. I confirm the candidate accepted it.
          </label>
        )}
        <FormError message={m.error?.message} />
      </form>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Duplicate warning                                                    */
/* ------------------------------------------------------------------ */

/** Reads the 409 duplicate payload the server sends on create/update. */
export function duplicateOf(err: unknown): { id: number; message: string } | null {
  if (err instanceof ApiError && err.code === 'duplicate_candidate') {
    const id = Number(err.details?.candidateId?.[0]);
    return id ? { id, message: err.message } : null;
  }
  return null;
}

export function DuplicateNotice({ id, message, children }: { id: number; message: string; children?: ReactNode }) {
  return (
    <div className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">
      <p>{message}</p>
      <div className="mt-2 flex items-center gap-3">
        <Link to={`/recruitment/candidates/${id}`} className="font-medium underline underline-offset-2">
          Open existing record
        </Link>
        {children}
      </div>
    </div>
  );
}

export function FollowupDate({ value, today }: { value: string | null; today: string }) {
  if (!value) return <span className="text-ink-3">—</span>;
  const due = value <= today;
  return <span className={`num ${due ? 'text-warn' : ''}`}>{date(value, true)}</span>;
}
