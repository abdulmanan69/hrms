import { useEffect } from 'react';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { FileDown, ListTree, Printer } from 'lucide-react';
import { payrollApi, type Payslip } from '../../api/payroll';
import { ErrorState, ICON, Loading, PageHeader, StatusTag } from '../../components/ui';
import { useAuth } from '../../lib/auth';
import { date, days, label, money, month } from '../../lib/format';
import { PayslipDetails } from './PayslipDetails';

/** Hides the app chrome (sidebar, top bar) and page padding when printing. */
const PRINT_CSS = `
@media print {
  @page { size: A4; margin: 14mm; }
  aside, header { display: none !important; }
  main { padding: 0 !important; max-width: none !important; animation: none !important; }
  body { background: #fff !important; }
}`;

const ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

function below1000(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  const rest = r < 20 ? ONES[r] : `${TENS[Math.floor(r / 10)]}${r % 10 ? '-' + ONES[r % 10] : ''}`;
  return [h ? `${ONES[h]} hundred` : '', rest].filter(Boolean).join(' ');
}

/** 56591 → "Fifty-six thousand five hundred ninety-one rupees" (Pakistani lakh/crore grouping) */
function inWords(n: number): string {
  if (n === 0) return 'Zero rupees';
  const neg = n < 0;
  let x = Math.abs(Math.round(n));
  const parts: string[] = [];
  const crore = Math.floor(x / 10_000_000);
  x %= 10_000_000;
  const lakh = Math.floor(x / 100_000);
  x %= 100_000;
  const thousand = Math.floor(x / 1000);
  x %= 1000;
  if (crore) parts.push(`${below1000(crore)} crore`);
  if (lakh) parts.push(`${below1000(lakh)} lakh`);
  if (thousand) parts.push(`${below1000(thousand)} thousand`);
  if (x) parts.push(below1000(x));
  const s = `${neg ? 'minus ' : ''}${parts.join(' ')} rupees`;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function PayslipView() {
  const { id } = useParams();
  const { can } = useAuth();
  const q = useQuery({ queryKey: ['payroll', 'payslip', Number(id)], queryFn: () => payrollApi.payslip(Number(id)) });
  // a link from the run opens the page at the details
  const loaded = !!q.data;
  useEffect(() => {
    if (loaded && window.location.hash === '#details') document.getElementById('details')?.scrollIntoView();
  }, [loaded]);

  if (q.isLoading) return <Loading />;
  if (q.error) return <ErrorState message={q.error.message} onRetry={() => q.refetch()} />;
  const p = q.data!;
  const back = can('payroll.view') ? { to: `/payroll/runs/${p.runId}`, label: `${month(p.periodMonth)} run` } : { to: '/me/payslips', label: 'My payslips' };

  return (
    <div>
      <style>{PRINT_CSS}</style>
      <div className="print:hidden">
        <PageHeader
          back={back}
          title={`${month(p.periodMonth)} payslip`}
          subtitle={p.name}
          actions={
            <>
              <a className="btn-secondary" href="#details" onClick={(e) => { e.preventDefault(); document.getElementById('details')?.scrollIntoView({ behavior: 'smooth' }); }}>
                <ListTree {...ICON} className="text-ink-3" /> Details
              </a>
              <button className="btn-secondary" onClick={() => window.print()}>
                <Printer {...ICON} className="text-ink-3" /> Print
              </button>
              <a className="btn-primary" href={payrollApi.payslipPdfUrl(p.id)}>
                <FileDown {...ICON} /> Download PDF
              </a>
            </>
          }
        />
      </div>
      <PayslipDocument p={p} />
      <PayslipDetails p={p} />
    </div>
  );
}

function PayslipDocument({ p }: { p: Payslip }) {
  const lines = (s: 'A' | 'B' | 'C') => (p.fullLines ?? p.lines).filter((l) => l.section === s);
  const at = p.attendance;
  const tw = p.tax?.working ?? null;
  return (
    <article className="card mx-auto max-w-[794px] px-8 py-8 print:max-w-none print:rounded-none print:border-0 print:p-0 print:shadow-none">
      <header className="flex items-start justify-between gap-4 border-b border-line pb-5">
        <div>
          {p.logo && <img src={p.logo} alt="" className="mb-2 max-h-10 max-w-[180px] object-contain" />}
          <p className="text-lg font-semibold">{p.company}</p>
          <p className="text-sm text-ink-3">Payslip for {month(p.periodMonth)}</p>
        </div>
        <div className="text-right">
          {p.runStatus === 'draft' ? <StatusTag value="draft" text="Draft, not final" /> : <StatusTag value={p.runStatus} />}
          {p.paidAt && <p className="mt-1 text-xs text-ink-3">Paid {date(p.paidAt.slice(0, 10))}</p>}
        </div>
      </header>

      <section className="grid grid-cols-2 gap-x-8 gap-y-3 border-b border-line py-5 text-sm sm:grid-cols-3">
        <Item label="Employee" value={p.name} />
        <Item label="SIP ID" value={p.sipId} mono />
        <Item label="Designation" value={p.designationTitle ?? '—'} />
        <Item label="Department" value={p.departmentName ?? '—'} />
        <Item label="Employment" value={label(p.employmentStatus)} />
        <Item label="Joined" value={date(p.dateOfJoining)} />
        {p.cnic && <Item label="CNIC" value={p.cnic} mono />}
        <Item label="Bank" value={p.bankName ?? '—'} />
        <Item label="Account" value={p.accountNo ?? '—'} mono />
      </section>

      <section className="grid grid-cols-2 gap-x-8 gap-y-3 border-b border-line py-5 text-sm sm:grid-cols-4">
        <Item label={p.basis === 'working' ? 'Working days' : 'Days in month'} value={String(p.daysOfMonth)} mono />
        <Item label="Paid days" value={days(p.currentSalaryDays + p.newSalaryDays)} mono />
        <Item label="Unpaid leave" value={days(p.unpaidDays)} mono />
        <Item label="Before joining" value={days(p.notJoinedDays)} mono />
      </section>

      {p.periods.length > 0 && (
        <section className="border-b border-line py-5">
          <p className="mb-2 text-xs text-ink-3">Rate periods</p>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-ink-3">
                <th className="py-1 text-left font-normal">Period</th>
                <th className="py-1 text-right font-normal">Monthly gross</th>
                <th className="py-1 text-right font-normal">Paid days</th>
              </tr>
            </thead>
            <tbody>
              {p.periods.map((r) => (
                <tr key={r.from}>
                  <td className="py-1">
                    {date(r.from, true)} – {date(r.to, true)}
                  </td>
                  <td className="num py-1 text-right">{money(r.monthlyGross)}</td>
                  <td className="num py-1 text-right">
                    {days(r.paidDays)}
                    <span className="text-ink-3">/{p.daysOfMonth}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="grid gap-x-8 py-5 sm:grid-cols-2 print:grid-cols-2">
        <div>
          <Block code="A" title="Gross earned" total={p.grossA} lines={lines('A')} />
          <Block code="B" title="Additions" total={p.totalAdditionsB} lines={lines('B')} sign="+" />
        </div>
        <div>
          <Block code="C" title="Deductions" total={p.totalDeductionsC} lines={lines('C')} sign="−" />
        </div>
      </section>

      <section className="border-t border-line py-4 text-sm">
        <p className="mb-2 text-xs font-medium text-ink-3">Attendance</p>
        <div className="grid grid-cols-3 gap-x-8 gap-y-3 sm:grid-cols-6 print:grid-cols-6">
          <Item label="Absent days" value={at ? days(at.absent) : '—'} mono />
          <Item label="Half days" value={at ? days(at.halfDays) : '—'} mono />
          <Item label="Late arrivals" value={at ? String(at.lates) : '—'} mono />
          <Item label="Left early" value={at ? String(at.earlyLeft ?? 0) : '—'} mono />
          {at?.adjusted != null ? (
            <>
              <Item label="Leave days" value={days(at.leave ?? 0)} mono />
              <Item label="Total" value={days(at.total ?? 0)} mono />
              <Item label="Adjusted" value={days(at.adjusted)} mono />
            </>
          ) : (
            <Item label="From paid leave" value={at ? days(at.leaveDays) : '—'} mono />
          )}
          <Item label="Days of pay cut" value={at ? days(at.days) : '—'} mono />
          <Item label="Amount cut" value={at ? money(at.amount) : '—'} mono />
        </div>
        {p.leaveUsed.length > 0 && (
          <p className="mt-2 text-xs text-ink-3">Paid leave used: {p.leaveUsed.map((u) => `${u.name} ${days(u.days)}`).join(', ')}</p>
        )}
      </section>

      <section className="border-t border-line py-4 text-sm">
        <p className="mb-2 text-xs font-medium text-ink-3">Income tax</p>
        <div className="grid grid-cols-3 gap-x-8 gap-y-3 sm:grid-cols-6 print:grid-cols-6">
          <Item label="Taxable this month" value={p.tax.taxable === null ? '—' : money(p.tax.taxable)} mono />
          <Item label="Tax-free medical" value={money(p.tax.medicalExempt)} mono />
          <Item label="Expected for year" value={tw ? money(tw.expectedYear) : '—'} mono />
          <Item label="Tax for the year" value={tw ? money(tw.taxForYear) : '—'} mono />
          <Item label="Cut before" value={tw ? money(tw.taxSoFar) : '—'} mono />
          <Item label="Tax this month" value={money(p.tax.withheld)} mono />
        </div>
      </section>

      <section className="border-t border-line py-4 text-sm">
        <p className="mb-2 text-xs font-medium text-ink-3">Sales this month</p>
        <div className="grid grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-4 print:grid-cols-4">
          <Item label="Sales closed" value={String(p.sales?.closer ?? 0)} mono />
          <Item label="Closer incentive" value={money(p.sales?.closerIncentive ?? 0)} mono />
          <Item label="Transfers sold" value={String(p.sales?.fronter ?? 0)} mono />
          <Item label="Fronter incentive" value={money(p.sales?.fronterIncentive ?? 0)} mono />
        </div>
        {p.rewards && p.rewards.length > 0 && (
          <ul className="mt-3 space-y-1 text-ink-2">
            {p.rewards.map((r, i) => (
              <li key={i} className="flex justify-between gap-4">
                <span>
                  {REWARD_LABEL[r.kind]}
                  {r.rule ? `, ${r.rule}` : ''}
                  {r.role ? ` (${r.role})` : ''}: {r.basis}
                </span>
                <span className="num whitespace-nowrap">
                  {r.kind === 'cancelled' ? '−' : ''}
                  {money(r.amount)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="border-t border-line py-4 text-sm">
        <p className="mb-2 text-xs font-medium text-ink-3">Loan / advance</p>
        {p.loan && p.loan.given.length > 0 && (
          <ul className="mb-3 space-y-1 text-ink-2">
            {p.loan.given.map((g, i) => (
              <li key={i}>
                {label(g.type)} of PKR <span className="num">{money(g.amount)}</span> given on {date(g.date)}
                {g.note ? <span className="text-ink-3"> ({g.note})</span> : null}
              </li>
            ))}
          </ul>
        )}
        <div className="grid grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-4 print:grid-cols-4">
          <Item label="Owed before" value={money(p.loan?.balanceBefore ?? 0)} mono />
          <Item label="Monthly installment" value={money(p.loan?.installment ?? 0)} mono />
          <Item label="Taken this month" value={money(p.loan?.deducted ?? 0)} mono />
          <Item label="Still owed" value={money(p.loan?.balanceAfter ?? 0)} mono />
        </div>
      </section>

      <section className="flex items-baseline gap-3 border-y-[3px] border-double border-ink/15 py-4">
        <span className="num w-4 text-xs text-ink-3">=</span>
        <span className="flex-1">
          <span className="text-sm font-medium">Net pay, PKR</span>
          <span className="block text-xs text-ink-3">{inWords(p.netTotal)}</span>
        </span>
        <span className="num text-xl font-medium text-brand print:text-ink">{money(p.netTotal)}</span>
      </section>

      <p className="mt-6 text-xs text-ink-3">
        Net = A + B − C. Gross earned is the monthly gross divided by {p.daysOfMonth} {p.basis === 'working' ? 'working' : 'calendar'} days, times the days paid at each rate. This is a system-generated payslip. Signature and stamp are not required.
      </p>
    </article>
  );
}

const REWARD_LABEL = {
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
} as const;

function Item({ label: l, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-ink-3">{l}</p>
      <p className={`mt-0.5 truncate ${mono ? 'num' : ''}`}>{value}</p>
    </div>
  );
}

function Block({ code, title, total, lines, sign }: { code: string; title: string; total: number; lines: Payslip['fullLines']; sign?: string }) {
  return (
    <div className="mb-4">
      <div className="flex items-baseline gap-3 border-b border-line pb-1.5">
        <span className="num w-4 text-xs text-ink-3">{code}</span>
        <span className="flex-1 text-sm font-medium">{title}</span>
        <span className="num text-sm">
          {sign && <span className="mr-1 text-ink-3">{sign}</span>}
          {money(total)}
        </span>
      </div>
      {lines.length === 0 ? (
        <p className="mt-1.5 pl-7 text-xs text-ink-3">None</p>
      ) : (
        <ul className="mt-1.5 space-y-1 pl-7">
          {lines.map((l, i) => (
            <li key={`${l.component}-${i}`} className="flex justify-between text-sm text-ink-2">
              <span>{l.component}</span>
              <span className="num">{money(l.amount)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
