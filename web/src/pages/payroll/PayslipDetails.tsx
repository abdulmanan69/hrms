import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { payrollApi, type Payslip, type SaleLine } from '../../api/payroll';
import { clock } from '../../api/attendance';
import { CardHead, ErrorState, Loading, Segmented, Tabs, Tag } from '../../components/ui';
import { date, label, money, month } from '../../lib/format';

const TH = 'border-b border-line px-3 py-2.5 text-left text-xs font-normal text-ink-3';
const TD = 'border-b border-line px-3 py-2';
const none = <span className="text-ink-3">–</span>;
const weekday = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-US', { weekday: 'short' });
const prevMonth = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
};

type Tab = 'attendance' | 'sales' | 'perks' | 'loan';

/**
 * The working behind a payslip on one screen: the month day by day, every sale
 * that was paid, not paid or taken back, each perk with what it was worked
 * from, and the loan ledger. Not printed.
 */
export function PayslipDetails({ p }: { p: Payslip }) {
  const [tab, setTab] = useState<Tab>('attendance');
  const q = useQuery({ queryKey: ['payroll', 'payslip', p.id, 'details'], queryFn: () => payrollApi.payslipDetails(p.id) });
  const d = q.data;

  return (
    <section id="details" className="card mx-auto mt-6 max-w-[794px] print:hidden">
      <CardHead title="Payments and deductions in detail" meta={`What the ${month(p.periodMonth)} payslip of ${p.name} was worked from`} />
      <div className="px-5 pb-5">
        <Tabs
          tabs={[
            { value: 'attendance', label: 'Attendance' },
            { value: 'sales', label: 'Sales', count: d?.sales.lines.length },
            { value: 'perks', label: 'Perks', count: p.rewards?.filter((r) => r.kind !== 'cancelled').length },
            { value: 'loan', label: 'Loan / advance' },
          ]}
          value={tab}
          onChange={setTab}
        />
        {tab === 'perks' ? (
          <Perks p={p} />
        ) : q.isLoading ? (
          <Loading inline />
        ) : q.error || !d ? (
          <ErrorState message={q.error?.message ?? 'Could not load the details'} onRetry={() => q.refetch()} />
        ) : tab === 'attendance' ? (
          <Attendance p={p} d={d.attendance} />
        ) : tab === 'sales' ? (
          <Sales p={p} d={d.sales} />
        ) : (
          <Loan p={p} entries={d.loan.entries} />
        )}
      </div>
    </section>
  );
}

function Figures({ items }: { items: Array<{ label: string; value: string | number; note?: string }> }) {
  return (
    <div className="mb-4 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
      {items.map((i) => (
        <div key={i.label} className="min-w-0">
          <p className="text-xs text-ink-3">{i.label}</p>
          <p className="num mt-0.5 text-base font-medium">{i.value}</p>
          {i.note && <p className="text-xs text-ink-3">{i.note}</p>}
        </div>
      ))}
    </div>
  );
}

function Attendance({ p, d }: { p: Payslip; d: import('../../api/payroll').PayslipDetails['attendance'] }) {
  const [all, setAll] = useState(false);
  const c = d.counts;
  const rows = d.days.filter((x) => (all ? true : x.column !== null && x.column !== 'present' && x.column !== 'off'));
  const cut = p.attendance;
  return (
    <div>
      <Figures
        items={[
          { label: 'Present', value: c.present ?? 0 },
          { label: 'Late', value: (c.latePaid ?? 0) + (c.lateUnpaid ?? 0), note: c.latePaid ? `${c.latePaid} approved` : undefined },
          { label: 'Left early', value: (c.earlyPaid ?? 0) + (c.earlyUnpaid ?? 0), note: c.earlyPaid ? `${c.earlyPaid} approved` : undefined },
          { label: 'Half shift', value: c.halfShift ?? 0 },
          { label: 'Absent', value: c.absent ?? 0 },
          { label: 'Leave', value: c.leave ?? 0 },
          { label: 'Days of pay cut', value: cut ? String(cut.days) : '0', note: cut ? undefined : 'Pay is not cut for attendance' },
          { label: 'Amount cut, PKR', value: money(cut?.amount ?? 0) },
        ]}
      />
      <div className="mb-3">
        <Segmented options={[{ value: 'some', label: 'Late, early, absent and leave' }, { value: 'all', label: 'Every day' }]} value={all ? 'all' : 'some'} onChange={(v) => setAll(v === 'all')} />
      </div>
      {rows.length === 0 ? (
        <p className="py-4 text-sm text-ink-3">{d.days.some((x) => x.column) ? 'Present on every working day that is marked' : 'No day of this month is marked'}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className={TH}>Date</th>
                <th className={TH}>Status</th>
                <th className={`${TH} text-right`}>Arrival</th>
                <th className={`${TH} text-right`}>Departure</th>
                <th className={`${TH} text-right`}>Late, min</th>
                <th className={`${TH} text-right`}>Early, min</th>
                <th className={TH}>Note</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((x) => (
                <tr key={x.day} className={x.column === 'off' ? 'text-ink-3' : ''}>
                  <td className={`${TD} whitespace-nowrap`}>
                    {date(x.day, true)} <span className="text-xs text-ink-3">{weekday(x.day)}</span>
                  </td>
                  <td className={`${TD} ${x.column === 'absent' ? 'text-bad' : ''}`}>{x.label || 'Not marked'}</td>
                  <td className={`${TD} num text-right`}>{clock(x.arrivalAt, d.timeZone)}</td>
                  <td className={`${TD} num text-right`}>{clock(x.departureAt, d.timeZone)}</td>
                  <td className={`${TD} num text-right`}>{x.lateMinutes || none}</td>
                  <td className={`${TD} num text-right`}>{x.earlyMinutes || none}</td>
                  <td className={`${TD} text-ink-2`}>{x.note ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-xs text-ink-3">The days as the attendance sheet shows them now.</p>
    </div>
  );
}

function stateTag(s: SaleLine) {
  if (s.state === 'paid') return <Tag tone="good">{s.of === 'current' ? 'Paid' : 'Paid last month'}</Tag>;
  if (s.state === 'paidCancelled') return <Tag tone="good">Paid, cancelled after the limit</Tag>;
  if (s.state === 'takenBack') return <Tag tone="bad">Cancelled, deducted on this payslip</Tag>;
  return <Tag tone="warn">Cancelled, not paid</Tag>;
}

function Sales({ p, d }: { p: Payslip; d: import('../../api/payroll').PayslipDetails['sales'] }) {
  const [show, setShow] = useState<'paid' | 'deducted' | 'all'>('paid');
  const [of, setOf] = useState<'current' | 'last'>('current');
  const isPaid = (s: SaleLine) => s.state === 'paid' || s.state === 'paidCancelled';
  const n = (f: (s: SaleLine) => boolean) => d.lines.filter(f).length;
  const takenBack = (p.rewards ?? []).filter((r) => r.kind === 'cancelled').reduce((sum, r) => sum + r.amount, 0);
  // a sale taken back belongs to an earlier month and is deducted in this one
  const inMonth = (s: SaleLine) => (of === 'current' ? s.of === 'current' || s.state === 'takenBack' : s.of === 'last' || (s.of === 'earlier' && s.state === 'takenBack'));
  const rows = d.lines.filter((s) => inMonth(s) && (show === 'all' ? true : show === 'paid' ? isPaid(s) : !isPaid(s)));
  const last = month(prevMonth(p.periodMonth));
  return (
    <div>
      {d.changed && (
        <p className="mb-4 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">
          The payslip was worked on {d.onPayslip.closer} closed and {d.onPayslip.fronter} fronted sales; the sales now give {d.now.closer} and {d.now.fronter}.
          {p.runStatus === 'draft' ? ' Recompute the run to bring the payslip up to date.' : ' The run is not a draft, so the payslip keeps its figures.'}
        </p>
      )}
      <Figures
        items={[
          { label: 'Paid, this month', value: n((s) => s.of === 'current' && isPaid(s)), note: `Incentive PKR ${money((p.sales?.closerIncentive ?? 0) + (p.sales?.fronterIncentive ?? 0))}` },
          { label: 'Cancelled, not paid', value: n((s) => s.of === 'current' && s.state === 'notPaid'), note: 'Of this month' },
          { label: 'Deducted on this payslip', value: n((s) => s.state === 'takenBack'), note: `Earlier sales cancelled now: PKR ${money(takenBack)}` },
          { label: `Paid, ${last}`, value: n((s) => s.of === 'last' && isPaid(s)), note: `${n((s) => s.of === 'last' && !isPaid(s))} cancelled` },
        ]}
      />
      <div className="mb-3 flex flex-wrap gap-3">
        <Segmented options={[{ value: 'current', label: month(p.periodMonth) }, { value: 'last', label: last }]} value={of} onChange={setOf} />
        <Segmented options={[{ value: 'paid', label: 'Paid sales' }, { value: 'deducted', label: 'Deducted and cancelled' }, { value: 'all', label: 'All' }]} value={show} onChange={setShow} />
      </div>
      {rows.length === 0 ? (
        <p className="py-4 text-sm text-ink-3">No such sales</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className={TH}>Sale date</th>
                <th className={TH}>Role</th>
                <th className={TH}>Reference</th>
                <th className={TH}>Client</th>
                <th className={`${TH} text-right`}>Value</th>
                <th className={TH}>Cancelled on</th>
                <th className={TH}>Result</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => (
                <tr key={s.id}>
                  <td className={`${TD} whitespace-nowrap`}>{date(s.saleDate, true)}</td>
                  <td className={`${TD} text-ink-2`}>{label(s.role)}</td>
                  <td className={`${TD} num`}>{s.reference ?? none}</td>
                  <td className={`${TD} text-ink-2`}>{s.client ?? none}</td>
                  <td className={`${TD} num text-right`}>{s.amount == null ? none : money(s.amount)}</td>
                  <td className={`${TD} whitespace-nowrap`}>{s.cancelledOn ? date(s.cancelledOn, true) : none}</td>
                  <td className={TD}>{stateTag(s)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-xs text-ink-3">
        The sales as the records stand now. A sale cancelled within the days of the person's incentive structure is not paid; one of an earlier month cancelled in this month is deducted here.
      </p>
    </div>
  );
}

const KIND: Record<string, string> = {
  percent: 'Client reward',
  gross: 'Gross sales reward',
  discount: 'Discount reward',
  discountCount: 'Discount reward',
  dpCount: 'Down payment reward',
  daily: 'Daily sales perk',
  firstPayment: 'First payment perk',
  award: 'Perk award',
  dpPercent: 'Down payment reward',
  dpTarget: 'Down payment target reward',
  management: 'Management perk',
  cancelled: 'Cancelled sales',
};

function Perks({ p }: { p: Payslip }) {
  const rewards = p.rewards ?? [];
  const incentive = [
    { name: 'Sales incentive', basis: `${p.sales?.closer ?? 0} counted sales closed`, amount: p.sales?.closerIncentive ?? 0 },
    { name: 'Fronter incentive', basis: `${p.sales?.fronter ?? 0} counted transfers sold`, amount: p.sales?.fronterIncentive ?? 0 },
  ].filter((x) => x.amount > 0);
  const manual = p.lines.filter((l) => l.isManual);
  const empty = incentive.length + rewards.length + manual.length === 0;
  return empty ? (
    <p className="py-4 text-sm text-ink-3">No incentive, perk or manual line on this payslip</p>
  ) : (
    <table className="w-full text-sm">
      <thead>
        <tr>
          <th className={TH}>Payment or deduction</th>
          <th className={TH}>Worked from</th>
          <th className={`${TH} text-right`}>PKR</th>
        </tr>
      </thead>
      <tbody>
        {incentive.map((x) => (
          <tr key={x.name}>
            <td className={TD}>{x.name}</td>
            <td className={`${TD} text-ink-2`}>{x.basis}</td>
            <td className={`${TD} num text-right`}>{money(x.amount)}</td>
          </tr>
        ))}
        {rewards.map((r, i) => (
          <tr key={i}>
            <td className={TD}>
              {KIND[r.kind] ?? r.kind}
              {r.rule ? `, ${r.rule}` : ''}
            </td>
            <td className={`${TD} text-ink-2`}>
              {r.basis}
              {r.role ? ` (${r.role})` : ''}
            </td>
            <td className={`${TD} num text-right ${r.kind === 'cancelled' ? 'text-bad' : ''}`}>
              {r.kind === 'cancelled' ? '−' : ''}
              {money(r.amount)}
            </td>
          </tr>
        ))}
        {manual.map((l) => (
          <tr key={l.id}>
            <td className={TD}>{l.component}</td>
            <td className={`${TD} text-ink-2`}>Added by hand, {l.section === 'B' ? 'addition' : 'deduction'}</td>
            <td className={`${TD} num text-right ${l.section === 'C' ? 'text-bad' : ''}`}>
              {l.section === 'C' ? '−' : ''}
              {money(l.amount)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Loan({ p, entries }: { p: Payslip; entries: import('../../api/payroll').PayslipDetails['loan']['entries'] }) {
  return (
    <div>
      <Figures
        items={[
          { label: 'Owed before', value: money(p.loan?.balanceBefore ?? 0) },
          { label: 'Monthly installment', value: money(p.loan?.installment ?? 0) },
          { label: 'Taken on this payslip', value: money(p.loan?.deducted ?? 0) },
          { label: 'Still owed', value: money(p.loan?.balanceAfter ?? 0) },
        ]}
      />
      {entries.length === 0 ? (
        <p className="py-4 text-sm text-ink-3">No loan or advance on record</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className={TH}>Date</th>
                <th className={TH}>Entry</th>
                <th className={`${TH} text-right`}>Amount</th>
                <th className={`${TH} text-right`}>Balance after</th>
                <th className={TH}>Note</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id}>
                  <td className={`${TD} whitespace-nowrap`}>{date(e.entryDate, true)}</td>
                  <td className={TD}>{label(e.entryType)}</td>
                  <td className={`${TD} num text-right ${e.amount < 0 ? 'text-ink-2' : ''}`}>{e.amount < 0 ? `−${money(-e.amount)}` : money(e.amount)}</td>
                  <td className={`${TD} num text-right`}>{money(e.balanceAfter)}</td>
                  <td className={`${TD} text-ink-2`}>{e.note ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-xs text-ink-3">The person's loan and advance ledger as it stands now, newest first.</p>
    </div>
  );
}
