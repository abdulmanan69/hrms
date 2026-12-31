import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Download, ExternalLink, FileDown, Landmark, ListTree, Pencil, RotateCcw, RefreshCw, Trash2, X } from 'lucide-react';
import { payrollApi, type Payslip, type PayslipLine, type Run, type SalesCheckRow, type Skipped } from '../../api/payroll';
import {
  ConfirmModal,
  EmptyState,
  ErrorState,
  Field,
  FormError,
  ICON,
  Loading,
  Modal,
  PageHeader,
  SearchInput,
  SipId,
  StatusTag,
  Tag,
  toast,
} from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { dateTime, days, money, month } from '../../lib/format';
import { Ledger, MoneyInput, SkippedList, type LedgerSection } from './shared';

type Action = 'approve' | 'pay' | 'reopen' | 'reopenPaid' | 'delete';

const CONFIRM: Record<Action, { title: string; label: string; body: (m: string) => string; danger?: boolean; /** a box to tick before the button works */ check?: string }> = {
  approve: {
    title: 'Approve run',
    label: 'Approve',
    body: (m) => `Approving locks every ${m} payslip and writes the loan deductions to each employee's ledger.`,
  },
  pay: {
    title: 'Mark as paid',
    label: 'Mark as paid',
    body: (m) =>
      `This is the last step. Every employee is told their ${m} payslip is ready and can open it, and the month's sales and awards are final. Check the totals and the bank file first: to change anything afterwards the run has to be reopened, corrected, approved and marked as paid all over again.`,
    check: 'I have checked the payslips and the salaries are sent',
  },
  reopenPaid: {
    title: 'Reopen a paid run',
    label: 'Reopen to edit',
    body: (m) =>
      `The ${m} run goes back to draft so it can be corrected or deleted. Employees lose sight of their ${m} payslip and are told it is being corrected; the loan deductions and the leave days the run took are given back. Money already sent by the bank is not changed by this. After the correction the run must be recomputed, approved and marked as paid again.`,
    danger: true,
    check: 'I understand this run has to be approved and paid again',
  },
  reopen: {
    title: 'Reopen run',
    label: 'Reopen',
    body: (m) => `The ${m} run goes back to draft and its loan deductions are removed from the ledgers.`,
  },
  delete: {
    title: 'Delete draft run',
    label: 'Delete draft',
    body: (m) => `Every ${m} payslip, including manual additions and deductions, is removed.`,
    danger: true,
  },
};

export function PayrollRunDetail() {
  const { id } = useParams();
  const runId = Number(id);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { can } = useAuth();
  const [search, setSearch] = useState('');
  const [openSlip, setOpenSlip] = useState<number | null>(null);
  const [confirm, setConfirmAction] = useState<Action | null>(null);
  const [checked, setChecked] = useState(false);
  const [reason, setReason] = useState('');
  // every dialog starts with its box empty and no reason
  const setConfirm = (a: Action | null) => {
    setChecked(false);
    setReason('');
    setConfirmAction(a);
  };
  const [recomputed, setRecomputed] = useState<{ skipped: Skipped[]; removed: Skipped[] } | null>(null);

  const q = useQuery({ queryKey: ['payroll', 'run', runId], queryFn: () => payrollApi.run(runId), enabled: Number.isFinite(runId) });

  const recompute = useMutation({
    mutationFn: () => payrollApi.recompute(runId),
    onSuccess: (res) => {
      void qc.invalidateQueries({ queryKey: ['payroll'] });
      toast('Run recomputed');
      if (res.skipped.length || res.removed.length) setRecomputed({ skipped: res.skipped, removed: res.removed });
    },
    onError: (e) => toast(e.message, 'bad'),
  });

  const act = useMutation({
    mutationFn: async (a: Action): Promise<Run | null> => {
      if (a === 'approve') return (await payrollApi.approve(runId)).run;
      if (a === 'pay') return (await payrollApi.pay(runId)).run;
      if (a === 'reopen') return (await payrollApi.reopen(runId)).run;
      if (a === 'reopenPaid') return (await payrollApi.reopen(runId, reason.trim())).run;
      await payrollApi.deleteRun(runId);
      return null;
    },
    onSuccess: (_r, a) => {
      setConfirm(null);
      void qc.invalidateQueries({ queryKey: ['payroll'] });
      toast({ approve: 'Run approved', pay: 'Run marked as paid', reopen: 'Run reopened', reopenPaid: 'Run reopened. It is a draft again', delete: 'Draft run deleted' }[a]);
      if (a === 'delete') navigate('/payroll/runs');
    },
  });

  const rows = useMemo(() => {
    const all = q.data?.payslips ?? [];
    const t = search.trim().toLowerCase();
    return t ? all.filter((p) => p.name.toLowerCase().includes(t) || p.sipId.toLowerCase().includes(t)) : all;
  }, [q.data, search]);

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState message={q.error.message} onRetry={() => q.refetch()} />;
  const { run, ledger, payslips } = q.data!;
  const label = month(run.periodMonth);
  const draft = run.status === 'draft';
  const negatives = payslips.filter((p) => p.netTotal < 0);
  const flagged = payslips.filter((p) => p.warnings.length > 0);

  const sections: LedgerSection[] = (['A', 'B', 'C'] as const).map((key) => {
    const l = ledger.find((x) => x.section === key)!;
    return {
      key,
      label: { A: 'Gross earned', B: 'Additions', C: 'Deductions' }[key],
      total: { A: run.totalA, B: run.totalB, C: run.totalC }[key],
      lines: l.lines.map((x) => ({ name: x.component, amount: x.amount })),
      empty: key === 'B' ? 'None yet. Open a payslip to add overtime, incentive or bonus' : undefined,
    };
  });

  const subtitle = [
    `${run.daysOfMonth} days, ${run.workingDays} working days`,
    run.paidAt ? `paid ${dateTime(run.paidAt)}` : run.approvedAt ? `approved ${dateTime(run.approvedAt)}` : `created ${dateTime(run.createdAt)}`,
  ].join(', ');

  return (
    <div>
      <PageHeader
        back={{ to: '/payroll/runs', label: 'Payroll runs' }}
        title={
          <span className="inline-flex items-center gap-3">
            {label} <StatusTag value={run.status} />
          </span>
        }
        subtitle={subtitle}
        actions={
          <>
            <a className="btn-secondary" href={payrollApi.exportUrl(runId)}>
              <Download {...ICON} className="text-ink-3" /> Export CSV
            </a>
            <a className="btn-secondary" href={payrollApi.runPdfUrl(runId)}>
              <FileDown {...ICON} className="text-ink-3" /> Payslips PDF
            </a>
            {!draft && can('payroll.approve') && (
              <a className="btn-secondary" href={payrollApi.bankUrl(runId)}>
                <Landmark {...ICON} className="text-ink-3" /> Bank file
              </a>
            )}
            {draft && can('payroll.manage') && (
              <>
                <button className="btn-secondary" onClick={() => setConfirm('delete')}>
                  <Trash2 {...ICON} className="text-ink-3" /> Delete draft
                </button>
                <button className="btn-secondary" disabled={recompute.isPending} onClick={() => recompute.mutate()}>
                  <RefreshCw {...ICON} className={`text-ink-3 ${recompute.isPending ? 'animate-spin' : ''}`} /> Recompute
                </button>
              </>
            )}
            {run.status === 'approved' && can('payroll.approve') && (
              <button className="btn-secondary" onClick={() => setConfirm('reopen')}>
                <RotateCcw {...ICON} className="text-ink-3" /> Reopen
              </button>
            )}
            {run.status === 'paid' && can('payroll.approve') && (
              <button className="btn-secondary" onClick={() => setConfirm('reopenPaid')}>
                <RotateCcw {...ICON} className="text-ink-3" /> Reopen to edit
              </button>
            )}
            {draft && can('payroll.approve') && (
              <button className="btn-primary" onClick={() => setConfirm('approve')} disabled={payslips.length === 0 || negatives.length > 0}>
                <Check {...ICON} /> Approve
              </button>
            )}
            {run.status === 'approved' && can('payroll.approve') && (
              <button className="btn-primary" onClick={() => setConfirm('pay')}>
                <Check {...ICON} /> Mark as paid
              </button>
            )}
          </>
        }
      />

      {negatives.length > 0 && (
        <p className="mb-6 rounded-lg bg-bad-soft px-4 py-3 text-sm text-bad">
          Net pay is negative for {negatives.map((n) => n.name).join(', ')}. Reduce their deductions before approving.
        </p>
      )}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="card min-w-0 overflow-hidden">
          <div className="card-head">
            <div className="flex items-baseline gap-2">
              <p className="card-title">Payslips</p>
              <span className="num text-xs text-ink-3">{payslips.length}</span>
            </div>
            <SearchInput value={search} onChange={setSearch} placeholder="Search name or SIP ID" className="w-full max-w-xs" />
          </div>
          {payslips.length === 0 ? (
            <EmptyState bare title="No payslips in this run" hint="Only active employees with a salary get a payslip. Activate them and add their salary, then press Recompute" />
          ) : rows.length === 0 ? (
            <EmptyState bare title="No one matches" hint="Try another name or SIP ID" />
          ) : (
            <div className="overflow-x-auto">
              <table className="table [&_td:first-child]:pl-5 [&_td:last-child]:pr-5 [&_td]:px-3 [&_th:first-child]:pl-5 [&_th:last-child]:pr-5 [&_th]:px-3">
                <thead>
                  <tr>
                    <th className="th">Employee</th>
                    <th className="th text-right">Paid days</th>
                    <th className="th text-right">Gross earned</th>
                    <th className="th text-right">Additions</th>
                    <th className="th text-right">Deductions</th>
                    <th className="th text-right">Net, PKR</th>
                    <th className="th" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((p) => (
                    <tr key={p.id} className="row-link" onClick={() => setOpenSlip(p.id)}>
                      <td className="td">
                        <div className="flex items-center gap-2">
                          <span className="font-medium">{p.name}</span>
                          <SipId id={p.sipId} />
                        </div>
                        <p className="mt-0.5 flex gap-2 text-xs text-ink-3">
                          <span>{p.departmentName ?? 'No department'}</span>
                          {p.hasIncrement && <span>Increment this month</span>}
                          {p.notJoinedDays > 0 && <span>Joined mid-month</span>}
                        </p>
                      </td>
                      <td className="td num text-right">
                        {days(p.paidDays)}
                        <span className="text-ink-3">/{run.daysOfMonth}</span>
                        {p.unpaidDays > 0 && <span className="block text-xs text-warn">{days(p.unpaidDays)} unpaid</span>}
                      </td>
                      <td className="td num text-right">{money(p.grossA)}</td>
                      <td className="td num text-right text-ink-2">{money(p.totalAdditionsB)}</td>
                      <td className="td num text-right text-ink-2">{money(p.totalDeductionsC)}</td>
                      <td className={`td num text-right font-medium ${p.netTotal < 0 ? 'text-bad' : ''}`}>{money(p.netTotal)}</td>
                      <td className="td text-right">
                        <Link
                          to={`/payroll/payslips/${p.id}#details`}
                          className="icon-btn inline-flex h-7 w-7"
                          title="Payments and deductions in detail"
                          aria-label={`Details of ${p.name}`}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <ListTree size={15} strokeWidth={1.5} />
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="space-y-4">
          <div className="card">
            <div className="card-head">
              <p className="card-title">{label} run</p>
              <span className="num text-xs text-ink-3">{payslips.length} payslips</span>
            </div>
            <div className="px-5 pb-4">
              <Ledger sections={sections} net={run.totalNet} />
            </div>
          </div>
          <SalesCheckCard runId={runId} />
          {flagged.length > 0 && (
            <div className="card">
              <div className="card-head">
                <p className="card-title">Check before approving</p>
              </div>
              <ul className="divide-y divide-line border-t border-line">
                {flagged.map((p) => (
                  <li key={p.id}>
                    <button className="w-full px-5 py-3 text-left transition-colors hover:bg-bg" onClick={() => setOpenSlip(p.id)}>
                      <span className="flex items-center gap-2 text-sm">
                        {p.name} <SipId id={p.sipId} />
                      </span>
                      {p.warnings.map((w) => (
                        <p key={w} className="mt-0.5 text-xs text-ink-3">
                          {w}
                        </p>
                      ))}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>

      {openSlip !== null && <PayslipEditor id={openSlip} editable={draft && can('payroll.manage')} onClose={() => setOpenSlip(null)} />}

      {confirm && (
        <ConfirmModal
          open
          title={CONFIRM[confirm].title}
          confirmLabel={CONFIRM[confirm].label}
          danger={CONFIRM[confirm].danger}
          busy={act.isPending}
          body={CONFIRM[confirm].body(label)}
          blocked={(!!CONFIRM[confirm].check && !checked) || (confirm === 'reopenPaid' && reason.trim().length < 5)}
          onConfirm={() => act.mutate(confirm)}
          onClose={() => {
            setConfirm(null);
            act.reset();
          }}
        >
          {confirm === 'reopenPaid' && (
            <label className="mt-4 block text-sm">
              Why is it reopened?
              <textarea className="input mt-1 h-20 py-2" maxLength={500} placeholder="What was wrong and what will be corrected" value={reason} onChange={(e) => setReason(e.target.value)} />
              <span className="mt-1 block text-xs text-ink-3">Kept in the audit trail</span>
            </label>
          )}
          {CONFIRM[confirm].check && (
            <label className="mt-4 flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
              {CONFIRM[confirm].check}
            </label>
          )}
          <div className="mt-3">
            <FormError message={act.error?.message} />
          </div>
        </ConfirmModal>
      )}

      {recomputed && (
        <Modal open title="Run recomputed" onClose={() => setRecomputed(null)}>
          <p className="text-sm text-ink-2">Manual additions and deductions were kept.</p>
          <SkippedList skipped={recomputed.removed} title="Removed from the run" />
          <SkippedList skipped={recomputed.skipped} title="Not included" />
        </Modal>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* One payslip, with manual B and C lines while the run is a draft     */
/* ------------------------------------------------------------------ */

function PayslipEditor({ id, editable, onClose }: { id: number; editable: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['payroll', 'payslip', id], queryFn: () => payrollApi.payslip(id) });
  const [adding, setAdding] = useState<'B' | 'C' | null>(null);
  const [editing, setEditing] = useState<PayslipLine | null>(null);

  const done = (p: Payslip) => {
    qc.setQueryData(['payroll', 'payslip', id], p);
    void qc.invalidateQueries({ queryKey: ['payroll', 'run'] });
    void qc.invalidateQueries({ queryKey: ['payroll', 'runs'] });
  };
  const remove = useMutation({
    mutationFn: (lineId: number) => payrollApi.removeLine(id, lineId),
    onSuccess: (p) => {
      done(p);
      toast('Line removed');
    },
    onError: (e) => toast(e.message, 'bad'),
  });

  const p = q.data;
  const lineItems = (section: 'A' | 'B' | 'C') =>
    (p?.lines ?? [])
      .filter((l) => l.section === section)
      .map((l) => ({
        key: l.id,
        name: (
          <span className="inline-flex items-center gap-2">
            {l.component}
            {l.isManual && section === 'C' && <span className="text-ink-3">manual</span>}
          </span>
        ),
        amount: l.amount,
        action:
          editable && l.isManual ? (
            <span className="flex">
              <button className="icon-btn h-6 w-6" aria-label={`Edit ${l.component}`} title="Edit" onClick={() => setEditing(l)}>
                <Pencil size={14} strokeWidth={1.5} />
              </button>
              <button className="icon-btn h-6 w-6" aria-label={`Remove ${l.component}`} title="Remove" onClick={() => remove.mutate(l.id)}>
                <X size={14} strokeWidth={1.5} />
              </button>
            </span>
          ) : undefined,
      }));

  return (
    <Modal open wide title={p ? `${p.name}, ${month(p.periodMonth)}` : 'Payslip'} onClose={onClose}>
      {q.isLoading ? (
        <Loading inline />
      ) : q.error ? (
        <ErrorState message={q.error.message} onRetry={() => q.refetch()} />
      ) : (
        p && (
          <div className="grid gap-6 md:grid-cols-5">
            <div className="md:col-span-3">
              <Ledger
                sections={[
                  { key: 'A', label: 'Gross earned', total: p.grossA, lines: lineItems('A') },
                  { key: 'B', label: 'Additions', total: p.totalAdditionsB, lines: lineItems('B'), empty: 'No additions' },
                  { key: 'C', label: 'Deductions', total: p.totalDeductionsC, lines: lineItems('C'), empty: 'No deductions' },
                ]}
                net={p.netTotal}
              />
              {editable && (
                <div className="mt-4 flex gap-2">
                  <button className="btn-secondary btn-sm" onClick={() => setAdding('B')}>
                    Add addition
                  </button>
                  <button className="btn-secondary btn-sm" onClick={() => setAdding('C')}>
                    Add deduction
                  </button>
                </div>
              )}
            </div>
            <div className="space-y-4 md:col-span-2">
              <div className="flex items-center gap-2">
                <SipId id={p.sipId} to={`/employees/${p.sipId}`} />
                <span className="text-sm text-ink-2">{p.designationTitle ?? p.departmentName ?? ''}</span>
              </div>
              <dl className="space-y-2 text-sm">
                <Row label="Days in month" value={`${p.daysOfMonth}${p.basis === 'working' ? ' working' : ''}`} />
                <Row label="Paid days, current rate" value={days(p.currentSalaryDays)} />
                {p.periods.length > 1 && <Row label="Paid days, new rate" value={days(p.newSalaryDays)} />}
                {p.notJoinedDays > 0 && <Row label="Before joining" value={days(p.notJoinedDays)} />}
                {p.unpaidDays > 0 && <Row label="Unpaid leave" value={days(p.unpaidDays)} />}
              </dl>
              <div>
                <p className="mb-1.5 text-xs text-ink-3">Rate periods</p>
                <ul className="space-y-1 text-xs">
                  {p.periods.map((r) => (
                    <li key={r.from} className="flex justify-between gap-2">
                      <span className="text-ink-2">
                        {r.from.slice(8)}–{r.to.slice(8)} at <span className="num">{money(r.monthlyGross)}</span>
                      </span>
                      <span className="num text-ink-3">{days(r.paidDays)} days</span>
                    </li>
                  ))}
                </ul>
              </div>
              {p.warnings.map((w) => (
                <p key={w} className="rounded-lg bg-warn-soft px-3 py-2 text-xs text-warn">
                  {w}
                </p>
              ))}
              <Link to={`/payroll/payslips/${p.id}`} className="btn-secondary btn-sm">
                <ExternalLink {...ICON} className="text-ink-3" /> Open payslip
              </Link>
              <Link to={`/payroll/payslips/${p.id}#details`} className="btn-secondary btn-sm">
                <ListTree {...ICON} className="text-ink-3" /> Details
              </Link>
              <a href={payrollApi.payslipPdfUrl(p.id)} className="btn-secondary btn-sm">
                <FileDown {...ICON} className="text-ink-3" /> PDF
              </a>
            </div>
          </div>
        )
      )}
      {adding && <LineModal payslipId={id} section={adding} onClose={() => setAdding(null)} onSaved={done} />}
      {editing && <LineModal payslipId={id} section={editing.section as 'B' | 'C'} line={editing} onClose={() => setEditing(null)} onSaved={done} />}
    </Modal>
  );
}

/** The sales counter check: the month's sales against what the payslips were worked on. */
function SalesCheckCard({ runId }: { runId: number }) {
  const q = useQuery({ queryKey: ['payroll', 'run', runId, 'sales-check'], queryFn: () => payrollApi.salesCheck(runId) });
  const [open, setOpen] = useState(false);
  const c = q.data;
  if (q.isLoading || q.error || !c || c.rows.length === 0) return null;
  const draft = c.runStatus === 'draft';
  const why = (r: SalesCheckRow) =>
    r.status === 'noPayslip'
      ? `${r.countedCloser + r.countedFronter} counted sales, no payslip in this run`
      : `payslip ${r.payslipCloser ?? 0} closed and ${r.payslipFronter ?? 0} fronted, the sales now give ${r.countedCloser} and ${r.countedFronter}`;
  return (
    <div className="card">
      <div className="card-head">
        <p className="card-title">Sales check</p>
        <button className="btn-secondary btn-sm" onClick={() => setOpen(true)}>
          Show all
        </button>
      </div>
      <div className="px-5 pb-4 text-sm">
        <dl className="space-y-1.5">
          <Row label="Sales received" value={String(c.totals.received)} />
          <Row label="Cancelled" value={String(c.totals.cancelled)} />
          <Row label="Counted for incentive" value={String(c.totals.counted)} />
          <Row label="On the payslips" value={String(c.totals.onPayslips)} />
        </dl>
        {c.flagged === 0 ? (
          <p className="mt-3 text-xs text-ink-3">The payslips of all {c.rows.length} people with sales match the sales counted now</p>
        ) : (
          <div className="mt-3 rounded-lg bg-warn-soft px-3 py-2 text-xs text-warn">
            <p className="font-medium">
              {c.flagged} {c.flagged === 1 ? 'person does' : 'people do'} not match{draft ? '. Recompute the run, or check them' : ''}
            </p>
            <ul className="mt-1 space-y-0.5">
              {c.rows
                .filter((r) => r.status !== 'ok')
                .slice(0, 5)
                .map((r) => (
                  <li key={r.sipId}>
                    {r.name}: {why(r)}
                  </li>
                ))}
            </ul>
          </div>
        )}
      </div>
      {open && (
        <Modal open wide title={`Sales check, ${month(c.month)}`} onClose={() => setOpen(false)}>
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th className="th">Employee</th>
                  <th className="th text-right">Closed</th>
                  <th className="th text-right">Fronted</th>
                  <th className="th text-right">Cancelled</th>
                  <th className="th text-right">Counted now</th>
                  <th className="th text-right">On payslip</th>
                  <th className="th">Check</th>
                </tr>
              </thead>
              <tbody>
                {c.rows.map((r) => (
                  <tr key={r.sipId}>
                    <td className="td">
                      <span className="flex items-center gap-2">
                        {r.payslipId ? (
                          <Link className="hover:underline" to={`/payroll/payslips/${r.payslipId}#details`}>
                            {r.name}
                          </Link>
                        ) : (
                          r.name
                        )}
                        <SipId id={r.sipId} />
                      </span>
                    </td>
                    <td className="td num text-right">{r.closer}</td>
                    <td className="td num text-right">{r.fronter}</td>
                    <td className="td num text-right text-ink-2">{r.cancelled}</td>
                    <td className="td num text-right">{r.countedCloser + r.countedFronter}</td>
                    <td className="td num text-right">{r.payslipCloser === null ? '—' : (r.payslipCloser ?? 0) + (r.payslipFronter ?? 0)}</td>
                    <td className="td">{r.status === 'ok' ? <Tag tone="good">Match</Tag> : r.status === 'noPayslip' ? <Tag tone="warn">No payslip</Tag> : <Tag tone="bad">Does not match</Tag>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-ink-3">
            Closed and fronted are the sales received for the month, cancelled ones included. Counted now leaves out the cancelled sales that earn nothing. On payslip is the count the payslip was
            worked on. Sales voided in the month: {c.rows.reduce((n, r) => n + r.voided, 0)}.
          </p>
        </Modal>
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-2">
      <dt className="text-ink-3">{label}</dt>
      <dd className="num">{value}</dd>
    </div>
  );
}

function LineModal({
  payslipId,
  section,
  line,
  onClose,
  onSaved,
}: {
  payslipId: number;
  section: 'B' | 'C';
  line?: PayslipLine;
  onClose: () => void;
  onSaved: (p: Payslip) => void;
}) {
  const catalog = useQuery({ queryKey: ['payroll', 'components'], queryFn: payrollApi.components });
  const items = (section === 'B' ? catalog.data?.additions : catalog.data?.deductions) ?? [];
  const options = items.map((i) => i.name);
  const initial = line?.component ?? '';
  const [choice, setChoice] = useState<string>(line ? '__custom' : '');
  const [custom, setCustom] = useState(initial);
  const [amount, setAmount] = useState(line ? String(line.amount) : '');
  // once the catalogue arrives: a known name selects itself, anything else stays typed
  useEffect(() => {
    if (!catalog.data) return;
    if (line) {
      if (options.includes(line.component)) {
        setChoice(line.component);
        setCustom('');
      }
    } else if (!choice) setChoice(options[0] ?? '__custom');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog.data]);
  const pick = (v: string) => {
    setChoice(v);
    const usual = items.find((i) => i.name === v)?.amount;
    if (usual && !line) setAmount(String(usual));
  };
  const component = choice === '__custom' ? custom.trim() : choice;
  // overtime is entered as hours; the amount comes from the person's pay and the overtime rule
  const rules = useQuery({ queryKey: ['payroll', 'rules'], queryFn: payrollApi.rules });
  const [hours, setHours] = useState('');
  const [byHours, setByHours] = useState(true);
  const overtime = !line && section === 'B' && component.toLowerCase() === 'overtime' && byHours;
  const ready = overtime ? Number(hours) > 0 : !!Number(amount);

  const save = useMutation({
    mutationFn: () =>
      line
        ? payrollApi.updateLine(payslipId, line.id, { component, amount: Number(amount) })
        : overtime
          ? payrollApi.addLine(payslipId, { section, component, hours: Number(hours) })
          : payrollApi.addLine(payslipId, { section, component, amount: Number(amount) }),
    onSuccess: (p) => {
      onSaved(p);
      toast(line ? 'Line updated' : section === 'B' ? 'Addition added' : 'Deduction added');
      onClose();
    },
  });

  return (
    <Modal
      open
      title={line ? `Edit ${line.component}` : section === 'B' ? 'Add addition' : 'Add deduction'}
      onClose={onClose}
      footer={
        <>
          <button className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" disabled={!component || !ready || save.isPending} onClick={() => save.mutate()}>
            Save
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Component">
          <select className="input" value={choice} onChange={(e) => pick(e.target.value)}>
            {options.map((o) => (
              <option key={o} value={o}>
                {o}
                {items.find((i) => i.name === o)?.amount ? ` (usually ${items.find((i) => i.name === o)!.amount!.toLocaleString('en-PK')})` : ''}
              </option>
            ))}
            <option value="__custom">Something else…</option>
          </select>
        </Field>
        {choice === '__custom' && (
          <Field label="Name">
            <input className="input" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder={section === 'B' ? 'Night shift allowance' : 'Salary advance recovery'} autoFocus />
          </Field>
        )}
        {overtime ? (
          <Field
            label="Overtime hours"
            hint={
              rules.data
                ? `Paid at ${rules.data.overtime?.multiplier ?? 2} times the hourly rate: monthly ${rules.data.overtime?.base ?? 'gross'} ÷ days of the month ÷ ${rules.data.overtime?.hoursPerDay ?? 8} hours`
                : undefined
            }
          >
            <input className="input num text-right" inputMode="decimal" autoFocus value={hours} onChange={(e) => setHours(e.target.value.replace(/[^\d.]/g, ''))} />
          </Field>
        ) : (
          <Field label="Amount, PKR" hint={section === 'B' ? 'Added on top of gross earned; counts toward withholding tax' : 'Taken off after the statutory deductions'}>
            <MoneyInput value={amount} onChange={setAmount} />
          </Field>
        )}
        {!line && section === 'B' && component.toLowerCase() === 'overtime' && (
          <button type="button" className="text-sm text-brand hover:underline" onClick={() => setByHours((v) => !v)}>
            {byHours ? 'Type an amount instead' : 'Enter hours instead'}
          </button>
        )}
        {section === 'C' && <Tag tone="neutral">PF, EOBI, withholding tax and loan installments are computed</Tag>}
        <FormError message={save.error?.message} />
      </div>
    </Modal>
  );
}
