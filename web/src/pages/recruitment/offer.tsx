/**
 * The offer on an application: the dialog that sets it, and the block on the
 * candidate page that shows it with the ready message and signing link.
 */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, Link2, Pencil } from 'lucide-react';
import { recruitmentApi, type Application } from '../../api/recruitment';
import { useAuth } from '../../lib/auth';
import { date, dateTime, money } from '../../lib/format';
import { Field, FormError, ICON, Modal, toast } from '../../components/ui';
import { MessageBox, copyText, offerMessage } from './messages';
import { invalidateRecruitment } from './shared';

export function OfferModal({ open, onClose, application, candidateName }: { open: boolean; onClose: () => void; application: Application | null; candidateName: string }) {
  const qc = useQueryClient();
  const { can } = useAuth();
  const defaults = useQuery({ queryKey: ['recruitment', 'offer', 'defaults'], queryFn: recruitmentApi.offerDefaults, enabled: open, staleTime: 60_000 });
  const [amount, setAmount] = useState('');
  const [joining, setJoining] = useState('');
  const [trainFrom, setTrainFrom] = useState('');
  const [trainTo, setTrainTo] = useState('');
  const [stipend, setStipend] = useState('');
  const [terms, setTerms] = useState('');
  const [saveTerms, setSaveTerms] = useState(false);
  const changing = !!application?.offer;
  const standard = defaults.data?.terms ?? '';

  useEffect(() => {
    if (!open) return;
    setAmount(application?.offer ? money(application.offer.amount) : '');
    setJoining(application?.offer?.joiningDate ?? '');
    setTrainFrom(application?.offer?.trainingStart ?? '');
    setTrainTo(application?.offer?.trainingEnd ?? '');
    setStipend(application?.offer?.stipend ? money(application.offer.stipend) : '');
    setTerms(application?.offer?.terms ?? '');
    setSaveTerms(false);
    // only when the dialog opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  // the company's standard terms, once they arrive, unless this offer already has its own
  useEffect(() => {
    if (open && !application?.offer && standard) setTerms((t) => t || standard);
  }, [open, application, standard]);

  const m = useMutation({
    mutationFn: () => {
      const n = Number(amount.replace(/[^\d]/g, ''));
      if (!n) throw new Error('Enter the monthly salary to offer');
      const st = Number(stipend.replace(/[^\d]/g, ''));
      if (trainTo && !trainFrom) throw new Error('Pick the day the training starts');
      if (st && !trainFrom) throw new Error('Enter the training dates the stipend is paid for');
      if (st > n) throw new Error('The training stipend is higher than the salary');
      if (trainFrom && trainTo && trainTo < trainFrom) throw new Error('The training cannot end before it starts');
      return recruitmentApi.makeOffer(application!.id, {
        amount: n,
        joiningDate: joining || null,
        trainingStart: trainFrom || null,
        trainingEnd: trainFrom ? trainTo || null : null,
        stipend: trainFrom && st ? st : null,
        terms: terms.trim() || null,
        saveTerms,
      });
    },
    onSuccess: (r) => {
      invalidateRecruitment(qc);
      toast(`${changing ? 'Offer changed' : 'Offer made'}: PKR ${money(r.application.offer?.amount)} a month`);
      onClose();
    },
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={changing ? `Change the offer to ${candidateName}` : `Make an offer to ${candidateName}`}
      description={changing ? 'The link already sent keeps working and shows the new offer' : `Moves the application to Offer made${application ? ` for ${application.positionApplied}` : ''}`}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose} disabled={m.isPending}>
            Cancel
          </button>
          <button type="submit" form="offer" className="btn-primary" disabled={m.isPending}>
            {changing ? 'Save offer' : 'Make offer'}
          </button>
        </>
      }
    >
      <form
        id="offer"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          m.mutate();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Monthly salary, PKR" required hint="Gross, before deductions">
            <input className="input num" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d,]/g, ''))} placeholder="45,000" autoFocus />
          </Field>
          <Field label="Joining date" hint="Optional">
            <input type="date" className="input" value={joining} onChange={(e) => setJoining(e.target.value)} />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Training starts" hint="Optional. Goes into the message, the offer and the signed letter">
            <input type="date" className="input" value={trainFrom} onChange={(e) => setTrainFrom(e.target.value)} />
          </Field>
          <Field label="Training ends" hint="Optional. Leave empty for one day">
            <input type="date" className="input" value={trainTo} min={trainFrom || undefined} onChange={(e) => setTrainTo(e.target.value)} />
          </Field>
        </div>
        <Field label="Stipend during training, PKR a month" hint="Optional. Paid in place of the salary for the training days; the salary starts the day after training ends">
          <input className="input num" inputMode="numeric" value={stipend} onChange={(e) => setStipend(e.target.value.replace(/[^\d,]/g, ''))} placeholder="15,000" />
        </Field>
        <Field label="Terms the candidate signs under" hint="Shown on the offer and printed on the signed letter">
          <textarea className="input" rows={7} maxLength={4000} value={terms} onChange={(e) => setTerms(e.target.value)} />
        </Field>
        {can('recruitment.manage') && terms.trim() !== '' && terms.trim() !== standard.trim() && (
          <label className="flex items-center gap-2 text-sm text-ink-2">
            <input type="checkbox" className="h-4 w-4 accent-brand" checked={saveTerms} onChange={(e) => setSaveTerms(e.target.checked)} />
            Use these terms for future offers too
          </label>
        )}
        <FormError message={m.error?.message} />
      </form>
    </Modal>
  );
}

/** The offer as it stands on one application, with what to do next. */
export function OfferBlock({
  app,
  candidateName,
  candidatePhone,
  candidateId,
  onChange,
}: {
  app: Application;
  candidateName: string;
  candidatePhone: string | null;
  candidateId: number;
  onChange: () => void;
}) {
  const { user } = useAuth();
  const offer = app.offer;
  if (!offer) return null;
  const url = app.offerPath ? `${window.location.origin}${app.offerPath}` : null;
  const open = app.currentStage === 'offer_made' && app.status !== 'rejected' && !offer.acceptedAt;

  return (
    <div className={`rounded-lg border px-4 py-3 ${offer.acceptedAt ? 'border-good/30 bg-good-soft/50' : 'border-line bg-bg'}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs text-ink-3">{offer.acceptedAt ? 'Offer accepted' : 'Offer'}</p>
          <p className="mt-0.5 text-sm">
            <span className="num text-base font-medium">PKR {money(offer.amount)}</span> <span className="text-ink-2">a month</span>
            {offer.joiningDate && <span className="text-ink-2"> · joining {date(offer.joiningDate)}</span>}
          </p>
          {offer.trainingStart && (
            <p className="mt-0.5 text-sm text-ink-2">
              Training {offer.trainingEnd && offer.trainingEnd !== offer.trainingStart ? `${date(offer.trainingStart)} to ${date(offer.trainingEnd)}` : date(offer.trainingStart)}
            </p>
          )}
          <p className="mt-1 text-xs text-ink-3">
            Set by {offer.madeByName ?? 'a user'} on {dateTime(offer.madeAt)}
          </p>
          {offer.acceptedAt && (
            <p className="mt-2 flex flex-wrap items-center gap-1.5 text-sm text-good">
              <BadgeCheck {...ICON} />
              Signed by {offer.signedName} on {dateTime(offer.acceptedAt)}
              {offer.documentId && (
                <a className="underline" href={`/api/v1/recruitment/candidates/${candidateId}/documents/${offer.documentId}/download`} target="_blank" rel="noreferrer">
                  Open the signed letter
                </a>
              )}
            </p>
          )}
        </div>
        {open && app.canOffer && (
          <button className="btn-ghost btn-sm" onClick={onChange}>
            <Pencil {...ICON} size={14} /> Change offer
          </button>
        )}
      </div>
      {open && url && (
        <div className="mt-3 border-t border-line pt-3">
          <MessageBox
            label="Send the candidate their offer. When they sign it, the application moves to Offer accepted by itself"
            phone={candidatePhone}
            text={offerMessage({ name: candidateName, position: app.positionApplied, company: user?.companyName ?? 'our company', amount: offer.amount, joiningDate: offer.joiningDate, trainingStart: offer.trainingStart, trainingEnd: offer.trainingEnd, stipend: offer.stipend, url })}
          />
          <button className="btn-ghost btn-sm mt-2" onClick={() => void copyText(url, 'Offer link copied')}>
            <Link2 {...ICON} size={14} /> Copy only the link
          </button>
        </div>
      )}
      {open && !url && <p className="mt-2 text-xs text-ink-3">A recruiter sends the candidate the offer link to sign.</p>}
    </div>
  );
}
