/**
 * "On record at another company": the alert HR sees when a candidate or an
 * employee here is, or was, an employee of a sister company. The server
 * matches on CNIC or phone number and gives the company, the status and the
 * dates (server: services/elsewhere.ts). With the permission for it, HR can
 * open the full record the other company holds (ElsewhereReport.tsx).
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import { api } from '../lib/api';
import { date, label } from '../lib/format';
import { ICON, useDebounced } from './ui';
import { useAuth } from '../lib/auth';
import { ElsewhereReportModal } from './ElsewhereReport';

/** Who is being looked at here: the server takes the CNIC and phones from the candidate or employee, or from what was typed. */
export interface ElsewhereSubject {
  candidateId?: number;
  employeeSipId?: string;
  cnic?: string | null;
  phones?: string[];
}

export interface ElsewhereRecord {
  companyId: number;
  company: string;
  name: string;
  sipId: string;
  status: 'pending' | 'active' | 'inactive';
  employmentStatus: string;
  designation: string | null;
  dateOfJoining: string;
  /** the day the record was deactivated; null while pending or active */
  leftOn: string | null;
  leftReason: string | null;
  matchedOn: Array<'CNIC' | 'phone'>;
}

const STATUS_TEXT: Record<ElsewhereRecord['status'], string> = {
  active: 'Active employee',
  pending: 'Hired, pending activation',
  inactive: 'Left',
};

export function ElsewhereAlert({ records, subject, className = '' }: { records: ElsewhereRecord[] | undefined; subject?: ElsewhereSubject; className?: string }) {
  const { can } = useAuth();
  const [open, setOpen] = useState<ElsewhereRecord | null>(null);
  if (!records || records.length === 0) return null;
  const mayOpen = !!subject && can('employees.elsewhere');
  const working = records.some((r) => r.status !== 'inactive');
  return (
    <div role="alert" className={`flex items-start gap-3 rounded-xl border px-4 py-3 ${working ? 'border-bad/30 bg-bad-soft/50' : 'border-warn/30 bg-warn-soft/40'} ${className}`}>
      <AlertTriangle {...ICON} className={`mt-0.5 shrink-0 ${working ? 'text-bad' : 'text-warn'}`} />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{working ? 'This person works at another company' : 'This person worked at another company'}</p>
        <ul className="mt-1 space-y-1.5">
          {records.map((r) => (
            <li key={`${r.company}:${r.sipId}`} className="text-sm text-ink-2">
              <span className="font-medium text-ink">{r.company}</span> · {STATUS_TEXT[r.status]}
              {r.status !== 'inactive' && `, ${label(r.employmentStatus).toLowerCase()}`}
              {r.designation ? `, ${r.designation}` : ''}
              <span className="block text-xs text-ink-3">
                {r.name} <span className="num">{r.sipId}</span> · Joined {date(r.dateOfJoining)}
                {r.status === 'inactive' && ` · Left ${r.leftOn ? date(r.leftOn) : 'on an unknown date'}`}
                {r.leftReason ? `: ${r.leftReason}` : ''} · Same {r.matchedOn.join(' and ')}
              </span>
              {mayOpen && (
                <button type="button" className="btn-secondary btn-sm mt-1.5" onClick={() => setOpen(r)}>
                  Open full record
                </button>
              )}
            </li>
          ))}
        </ul>
      </div>
      {open && subject && <ElsewhereReportModal record={open} subject={subject} onClose={() => setOpen(null)} />}
    </div>
  );
}

const digits = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '');

/** The check for a form: asks once a full CNIC (13 digits) or a full phone number (10 digits) is typed. */
export function ElsewhereCheck({ cnic, phones, className }: { cnic?: string | null; phones?: Array<string | null | undefined>; className?: string }) {
  const c = digits(cnic).length === 13 ? digits(cnic) : '';
  const p = (phones ?? []).map(digits).filter((d) => d.length >= 10);
  const key = useDebounced(`${c}|${p.join(',')}`, 500);
  const q = useQuery({
    queryKey: ['elsewhere', key],
    queryFn: () => {
      const [kc, kp] = key.split('|');
      return api<{ data: ElsewhereRecord[] }>('/recruitment/elsewhere', { method: 'POST', body: { cnic: kc || null, phones: kp ? kp.split(',') : [] } });
    },
    enabled: key !== '|',
    staleTime: 60_000,
  });
  if (key === '|') return null;
  const [kc, kp] = key.split('|');
  return <ElsewhereAlert records={q.data?.data} subject={{ cnic: kc || null, phones: kp ? kp.split(',') : [] }} className={className} />;
}
