/**
 * The full record another company holds on a person being looked at here
 * (server: services/elsewhereReport.ts). Opening it is written to the audit
 * trail of both companies.
 */
import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, API_BASE } from '../lib/api';
import { date, dateTime, fileSize, label, money } from '../lib/format';
import { ErrorState, Loading, Modal } from './ui';
import type { ElsewhereRecord, ElsewhereSubject } from './Elsewhere';

interface Report {
  company: string;
  matchedOn: string[];
  person: {
    sipId: string;
    name: string;
    cnic: string | null;
    email: string | null;
    phone: string | null;
    altPhone: string | null;
    address: string | null;
    gender: string | null;
    dateOfBirth: string | null;
    bankName: string | null;
    accountNo: string | null;
    remarks: string | null;
  };
  job: {
    status: string;
    employmentStatus: string;
    department: string | null;
    designation: string | null;
    manager: string | null;
    dateOfJoining: string;
    leftOn: string | null;
    leftReason: string | null;
  };
  salary: Array<{ effectiveFrom: string; gross: number; basic: number; houseRent: number; medical: number; note: string | null }>;
  payslips: Array<{ month: string; status: string; grossA: number; additions: number; deductions: number; net: number }>;
  loans: { balance: number; entries: Array<{ type: string; amount: number; date: string; note: string | null; balanceAfter: number }> };
  leave: Array<{ type: string | null; startDate: string; endDate: string; totalDays: number; unpaidDays: number; status: string; reason: string | null }>;
  attendance: Array<{ month: string; status: string; days: number }>;
  sales: Array<{ month: string; closer: number; fronter: number; voided: number; cancelled: number }>;
  interviews: Array<{ at: string; mode: string; outcome: string | null; rating: number | null; notes: string | null }>;
  documents: Array<{ token: string; from: 'employee' | 'candidate'; type: string; fileName: string; mimeType: string; sizeBytes: number; uploadedAt: string }>;
  history: Array<{ action: string; summary: string | null; at: string | null; by: string | null }>;
}

const docUrl = (token: string, download = false) => `${API_BASE}/recruitment/elsewhere/document/${token}${download ? '?download=1' : ''}`;

export function ElsewhereReportModal({ record, subject, onClose }: { record: ElsewhereRecord; subject: ElsewhereSubject; onClose: () => void }) {
  const q = useQuery({
    queryKey: ['elsewhere', 'report', record.companyId, record.sipId, subject],
    queryFn: () => api<Report>('/recruitment/elsewhere/report', { method: 'POST', body: { companyId: record.companyId, sipId: record.sipId, ...subject } }),
    staleTime: 10 * 60_000,
    retry: false,
  });
  return (
    <Modal
      open
      wide
      title={`${record.name} at ${record.company}`}
      description={`The full record ${record.company} holds. Opening it is noted in the audit trail of both companies`}
      onClose={onClose}
      footer={
        <button className="btn-secondary" onClick={onClose}>
          Close
        </button>
      }
    >
      {q.isLoading ? <Loading /> : q.error ? <ErrorState message={q.error.message} onRetry={() => q.refetch()} /> : <Body r={q.data!} />}
    </Modal>
  );
}

function Body({ r }: { r: Report }) {
  const p = r.person;
  const j = r.job;
  const months = [...new Set(r.attendance.map((a) => a.month))];
  return (
    <div className="space-y-6 text-sm">
      <Section title="Person">
        <Grid>
          <Item k="Name" v={p.name} />
          <Item k="SIP ID" v={p.sipId} mono />
          <Item k="CNIC" v={p.cnic} mono />
          <Item k="Date of birth" v={p.dateOfBirth ? date(p.dateOfBirth) : null} />
          <Item k="Gender" v={p.gender ? label(p.gender) : null} />
          <Item k="Phone" v={[p.phone, p.altPhone].filter(Boolean).join(', ') || null} mono />
          <Item k="Email" v={p.email} />
          <Item k="Address" v={p.address} />
          <Item k="Bank" v={[p.bankName, p.accountNo].filter(Boolean).join(', ') || null} />
        </Grid>
        {p.remarks && <p className="mt-3 text-ink-2">Remarks: {p.remarks}</p>}
      </Section>

      <Section title="Job">
        <Grid>
          <Item k="Status" v={j.status === 'inactive' ? 'Left' : label(j.status)} />
          <Item k="Employment" v={label(j.employmentStatus)} />
          <Item k="Department" v={j.department} />
          <Item k="Designation" v={j.designation} />
          <Item k="Manager" v={j.manager} />
          <Item k="Joined" v={date(j.dateOfJoining)} />
          {j.status === 'inactive' && <Item k="Left on" v={j.leftOn ? date(j.leftOn) : 'Unknown date'} />}
          {j.status === 'inactive' && <Item k="Reason for leaving" v={j.leftReason} />}
        </Grid>
      </Section>

      <Section title="Documents" empty={r.documents.length === 0 && 'No documents on record'}>
        <ul className="divide-y divide-line">
          {r.documents.map((d) => (
            <li key={d.token} className="flex items-center gap-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate">{d.fileName}</p>
                <p className="text-xs text-ink-3">
                  {label(d.type)} · {d.from === 'candidate' ? 'Sent when applying' : 'Employee file'} · {fileSize(d.sizeBytes)} · {date(d.uploadedAt.slice(0, 10))}
                </p>
              </div>
              <a className="btn-secondary btn-sm" href={docUrl(d.token)} target="_blank" rel="noreferrer">
                Open
              </a>
              <a className="btn-ghost btn-sm" href={docUrl(d.token, true)}>
                Download
              </a>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Salary" empty={r.salary.length === 0 && 'No salary on record'}>
        <Table head={['From', 'Gross', 'Basic', 'House rent', 'Medical', 'Note']} rows={r.salary.map((s) => [date(s.effectiveFrom), money(s.gross), money(s.basic), money(s.houseRent), money(s.medical), s.note ?? ''])} />
      </Section>

      <Section title="Payslips" empty={r.payslips.length === 0 && 'No payslips'}>
        <Table head={['Month', 'Run', 'Gross', 'Additions', 'Deductions', 'Net']} rows={r.payslips.map((s) => [s.month, label(s.status), money(s.grossA), money(s.additions), money(s.deductions), money(s.net)])} />
      </Section>

      <Section title={`Loans and advances${r.loans.entries.length ? `: PKR ${money(r.loans.balance)} still owed` : ''}`} empty={r.loans.entries.length === 0 && 'None'}>
        <Table head={['Date', 'Entry', 'Amount', 'Owed after', 'Note']} rows={r.loans.entries.map((l) => [date(l.date), label(l.type), money(l.amount), money(l.balanceAfter), l.note ?? ''])} />
      </Section>

      <Section title="Leave" empty={r.leave.length === 0 && 'No leave requests'}>
        <Table
          head={['From', 'To', 'Type', 'Days', 'Unpaid', 'Status', 'Reason']}
          rows={r.leave.map((l) => [date(l.startDate), date(l.endDate), l.type ?? '', String(l.totalDays), String(l.unpaidDays), label(l.status), l.reason ?? ''])}
        />
      </Section>

      <Section title="Attendance, days per month" empty={months.length === 0 && 'No attendance on record'}>
        <Table
          head={['Month', 'Days']}
          rows={months.map((m) => [
            m,
            r.attendance
              .filter((a) => a.month === m)
              .map((a) => `${a.days} ${a.status === 'worked' ? 'worked (dialer)' : label(a.status).toLowerCase()}`)
              .join(', '),
          ])}
        />
      </Section>

      <Section title="Sales" empty={r.sales.length === 0 && 'No sales'}>
        <Table head={['Month', 'Closed', 'Fronted', 'Cancelled', 'Voided']} rows={r.sales.map((s) => [s.month, String(s.closer), String(s.fronter), String(s.cancelled), String(s.voided)])} />
      </Section>

      <Section title="Interviews when applying there" empty={r.interviews.length === 0 && 'None on record'}>
        <Table head={['When', 'Mode', 'Outcome', 'Rating', 'Notes']} rows={r.interviews.map((i) => [dateTime(i.at), label(i.mode), i.outcome ? label(i.outcome) : '', i.rating != null ? String(i.rating) : '', i.notes ?? ''])} />
      </Section>

      <Section title="History of the record" empty={r.history.length === 0 && 'No history'}>
        <ul className="space-y-1.5">
          {r.history.map((h, i) => (
            <li key={i} className="text-ink-2">
              <span className="text-xs text-ink-3">{dateTime(h.at)}</span> · {h.by ?? 'System'} {h.summary ?? h.action}
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}

function Section({ title, empty, children }: { title: string; empty?: string | false; children: ReactNode }) {
  return (
    <section>
      <p className="mb-2 text-xs font-medium text-ink-3">{title}</p>
      {empty ? <p className="text-ink-3">{empty}</p> : children}
    </section>
  );
}

function Grid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-3">{children}</div>;
}

function Item({ k, v, mono }: { k: string; v: string | null; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-ink-3">{k}</p>
      <p className={`break-words ${mono ? 'num' : ''}`}>{v || '—'}</p>
    </div>
  );
}

function Table({ head, rows }: { head: string[]; rows: string[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left">
        <thead>
          <tr className="text-xs text-ink-3">
            {head.map((h) => (
              <th key={h} className="pb-1.5 pr-4 font-normal">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-line">
              {r.map((c, k) => (
                <td key={k} className="num py-1.5 pr-4 align-top text-ink-2">
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
