import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { attendanceApi, clock, REPORT_COLUMNS, type DayEndPerson, type PeopleFilter, type ReportColumn, type ReportCounts, type SummaryReport } from '../../api/attendance';
import { currentMonth } from '../../api/sales';
import { CardHead, EmptyState, ErrorState, ICON, Loading, Stat, Tabs } from '../../components/ui';
import { date } from '../../lib/format';

type Choices = { leads: { sipId: string; name: string }[]; sittings: string[] };
type Props = { filter: PeopleFilter; onChoices?: (c: Choices) => void };

const TH = 'border-b border-line px-3 py-2.5 font-normal';
const TD = 'border-b border-line px-3 py-2';
const dash = (n: number) => (n === 0 ? <span className="text-ink-3">–</span> : n);
/** 4.75 → "4.75", 2 → "2" */
const days = (n: number) => String(Math.round(n * 100) / 100);
const lastDayOf = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
};

/** The reports HR kept in the Day End Stats workbook. */
export function ReportsView({ filter, onChoices }: Props) {
  const [tab, setTab] = useState<'day' | 'summary'>('day');
  return (
    <div>
      <Tabs
        tabs={[
          { value: 'day', label: 'Day end' },
          { value: 'summary', label: 'Summary' },
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === 'day' ? <DayEnd filter={filter} onChoices={onChoices} /> : <Summary filter={filter} onChoices={onChoices} />}
    </div>
  );
}

function DayEnd({ filter, onChoices }: Props) {
  const [day, setDay] = useState('');
  const q = useQuery({ queryKey: ['attendance', 'report', 'day', day, filter], queryFn: () => attendanceApi.dayEnd({ day: day || undefined, ...filter }) });
  const r = q.data;
  useEffect(() => {
    if (r) onChoices?.({ leads: r.leads, sittings: r.sittings });
  }, [r, onChoices]);

  if (q.isLoading) return <Loading />;
  if (q.error || !r) return <ErrorState message={q.error?.message ?? 'Could not load the report'} onRetry={() => q.refetch()} />;
  // only the statuses someone has that day, as the workbook shows them
  const shown = REPORT_COLUMNS.filter((c) => r.totals[c] > 0);
  const marked = REPORT_COLUMNS.reduce((n, c) => n + r.totals[c], 0);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <input type="date" className="input w-auto" value={r.day} max={r.today} onChange={(e) => e.target.value && setDay(e.target.value)} aria-label="Shift day" />
        <p className="text-sm text-ink-2">
          Staff attendance report, {date(r.day)}
          {r.unmarked > 0 && <span className="text-ink-3"> · {r.unmarked} not marked yet</span>}
        </p>
      </div>

      {marked === 0 ? (
        <EmptyState title="Nothing marked for this day" hint="Mark the day in the Day view, or wait for the dialer, and the report fills in" />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Came in" value={r.attended} note="Present, late, left early or a half shift" />
            <Stat label="Leave or NCNS" value={r.away} note={`${r.totals.absent} unpaid, ${r.totals.leave} on leave`} />
            <Stat label="Late arrival or early left" value={r.lateOrEarly} note={`${r.totals.lateUnpaid + r.totals.earlyUnpaid} unpaid`} />
            <Stat label="Half shift" value={r.totals.halfShift} />
          </div>

          <div className="mt-4 grid items-start gap-4 xl:grid-cols-2">
            <div className="card overflow-x-auto">
              <CardHead title="By designation" meta="How many people of each designation had each status" />
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-ink-3">
                    <th className={`${TH} pl-4`}>Designation</th>
                    {shown.map((c) => (
                      <th key={c} className={`${TH} text-right`}>
                        {r.labels[c]}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {r.byDesignation.map((d) => (
                    <tr key={d.designation}>
                      <td className={`${TD} pl-4`}>{d.designation}</td>
                      {shown.map((c) => (
                        <td key={c} className={`${TD} num text-right`}>
                          {dash(d.counts[c])}
                        </td>
                      ))}
                    </tr>
                  ))}
                  <tr className="font-medium">
                    <td className="px-3 py-2.5 pl-4">Total</td>
                    {shown.map((c) => (
                      <td key={c} className="num px-3 py-2.5 text-right">
                        {r.totals[c]}
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>

            <PeopleCard
              title="Not simply present"
              meta={`${r.exceptions.length} ${r.exceptions.length === 1 ? 'person' : 'people'}: late, left early, half shift, absent or on leave`}
              people={r.exceptions}
              tz={r.timeZone}
              empty="Everyone who was due came in on time"
            />
          </div>

          <div className="mt-4">
            <PeopleCard title="Arrival times" meta="Who came in, earliest first" people={r.arrivals} tz={r.timeZone} empty="Nobody came in" />
          </div>
        </>
      )}
    </div>
  );
}

function PeopleCard({ title, meta, people, tz, empty }: { title: string; meta: string; people: DayEndPerson[]; tz: string; empty: string }) {
  return (
    <div className="card overflow-x-auto">
      <CardHead title={title} meta={meta} />
      {people.length === 0 ? (
        <p className="px-4 py-6 text-sm text-ink-3">{empty}</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-xs text-ink-3">
              <th className={`${TH} pl-4`}>Name</th>
              <th className={TH}>Department</th>
              <th className={TH}>Designation</th>
              <th className={TH}>Shift status</th>
              <th className={`${TH} text-right`}>Arrival</th>
            </tr>
          </thead>
          <tbody>
            {people.map((p) => (
              <tr key={p.sipId}>
                <td className={`${TD} pl-4`}>
                  <Link className="hover:underline" to={`/employees/${encodeURIComponent(p.sipId)}`}>
                    {p.name}
                  </Link>
                </td>
                <td className={`${TD} text-ink-2`}>{p.department ?? '—'}</td>
                <td className={`${TD} text-ink-2`}>{p.designation ?? '—'}</td>
                <td className={TD}>{p.label}</td>
                <td className={`${TD} num text-right`}>{clock(p.arrivalAt, tz)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

const UNPAID: ReportColumn[] = ['halfShift', 'absent', 'earlyUnpaid', 'lateUnpaid'];
const PAID: ReportColumn[] = ['earlyPaid', 'latePaid'];

function Summary({ filter, onChoices }: Props) {
  const ym = currentMonth();
  const [from, setFrom] = useState(`${ym}-01`);
  const [to, setTo] = useState(lastDayOf(ym));
  const ok = from <= to;
  const q = useQuery({ queryKey: ['attendance', 'report', 'summary', from, to, filter], queryFn: () => attendanceApi.summary({ from, to, ...filter }), enabled: ok });
  const r = q.data;
  useEffect(() => {
    if (r) onChoices?.({ leads: r.leads, sittings: r.sittings });
  }, [r, onChoices]);
  // people with nothing but present and off days have nothing to show, as in the workbook
  const rows = (r?.rows ?? []).filter((x) => REPORT_COLUMNS.some((c) => c !== 'present' && c !== 'off' && x.counts[c] > 0));

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <input type="date" className="input w-auto" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} aria-label="From" />
        <span className="text-sm text-ink-3">to</span>
        <input type="date" className="input w-auto" value={to} onChange={(e) => e.target.value && setTo(e.target.value)} aria-label="To" />
        {r && rows.length > 0 && (
          <button className="btn-secondary ml-auto" onClick={() => download(r, rows)}>
            <Download {...ICON} className="text-ink-3" /> Download
          </button>
        )}
      </div>

      {!ok ? (
        <EmptyState title="The first day is after the last day" hint="Pick a range that runs forward" />
      ) : q.isLoading ? (
        <Loading />
      ) : q.error || !r ? (
        <ErrorState message={q.error?.message ?? 'Could not load the summary'} onRetry={() => q.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState title="Nothing to report" hint="Nobody was late, left early, absent or on leave in these days" />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Unpaid days" value={days(r.unpaidDays)} note="Absence 1, half shift ½, late or early ¼" accent />
            <Stat label="NCNS (unpaid)" value={r.totals.absent} />
            <Stat label="Unpaid late or early" value={r.totals.lateUnpaid + r.totals.earlyUnpaid} note={`${r.totals.latePaid + r.totals.earlyPaid} more were approved`} />
            <Stat label="Leave days" value={r.totals.leave} note={r.leaveTypes.join(', ') || undefined} />
          </div>

          <div className="card mt-4 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-ink-3">
                  <th className={`${TH} pl-4`} rowSpan={2}>
                    Name
                  </th>
                  <th className={`${TH} border-l text-center`} colSpan={UNPAID.length + 1}>
                    Unpaid record
                  </th>
                  <th className={`${TH} border-l text-center`} colSpan={PAID.length + Math.max(1, r.leaveTypes.length)}>
                    Paid record
                  </th>
                  <th className={`${TH} border-l text-right`} rowSpan={2}>
                    Score
                  </th>
                </tr>
                <tr className="text-left text-xs text-ink-3">
                  {UNPAID.map((c, i) => (
                    <th key={c} className={`${TH} text-right ${i === 0 ? 'border-l' : ''}`}>
                      {r.labels[c]}
                    </th>
                  ))}
                  <th className={`${TH} text-right`}>Unpaid days</th>
                  {(r.leaveTypes.length ? r.leaveTypes : ['Leave']).map((t, i) => (
                    <th key={t} className={`${TH} text-right ${i === 0 ? 'border-l' : ''}`}>
                      {t}
                    </th>
                  ))}
                  {PAID.map((c) => (
                    <th key={c} className={`${TH} text-right`}>
                      {r.labels[c]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((x) => (
                  <tr key={x.sipId}>
                    <td className={`${TD} pl-4`}>
                      <Link className="hover:underline" to={`/employees/${encodeURIComponent(x.sipId)}`}>
                        {x.name}
                      </Link>
                      {x.designation && <span className="block text-xs text-ink-3">{x.designation}</span>}
                    </td>
                    {UNPAID.map((c, i) => (
                      <td key={c} className={`${TD} num text-right ${i === 0 ? 'border-l' : ''}`}>
                        {dash(x.counts[c])}
                      </td>
                    ))}
                    <td className={`${TD} num text-right font-medium`}>{x.unpaidDays === 0 ? dash(0) : days(x.unpaidDays)}</td>
                    {(r.leaveTypes.length ? r.leaveTypes : ['Leave']).map((t, i) => (
                      <td key={t} className={`${TD} num text-right ${i === 0 ? 'border-l' : ''}`}>
                        {dash(x.leaveByType[t] ?? 0)}
                      </td>
                    ))}
                    {PAID.map((c) => (
                      <td key={c} className={`${TD} num text-right`}>
                        {dash(x.counts[c])}
                      </td>
                    ))}
                    <td className={`${TD} num border-l text-right`}>{x.score === null ? <span className="text-ink-3">–</span> : x.score}</td>
                  </tr>
                ))}
                <tr className="font-medium">
                  <td className="px-3 py-2.5 pl-4">Total</td>
                  {UNPAID.map((c, i) => (
                    <td key={c} className={`num px-3 py-2.5 text-right ${i === 0 ? 'border-l border-line' : ''}`}>
                      {r.totals[c]}
                    </td>
                  ))}
                  <td className="num px-3 py-2.5 text-right">{days(r.unpaidDays)}</td>
                  {(r.leaveTypes.length ? r.leaveTypes : ['Leave']).map((t, i) => (
                    <td key={t} className={`num px-3 py-2.5 text-right ${i === 0 ? 'border-l border-line' : ''}`}>
                      {rows.reduce((n, x) => n + (x.leaveByType[t] ?? 0), 0)}
                    </td>
                  ))}
                  {PAID.map((c) => (
                    <td key={c} className="num px-3 py-2.5 text-right">
                      {r.totals[c]}
                    </td>
                  ))}
                  <td className="border-l border-line px-3 py-2.5" />
                </tr>
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-ink-3">
            Unpaid days = NCNS + half shifts ÷ 2 + (unpaid late arrivals + unpaid early leavings) ÷ 4. People with nothing but present and off days are not listed.
          </p>
        </>
      )}
    </div>
  );
}

/** The summary as a CSV file, one row a person. */
function download(r: SummaryReport, rows: SummaryReport['rows']) {
  const cols: ReportColumn[] = [...UNPAID, ...PAID];
  const cell = (v: string | number | null) => {
    const s = v === null ? '' : String(v);
    // a leading =, +, - or @ would be run as a formula by a spreadsheet
    const safe = /^[=+\-@]/.test(s) && typeof v === 'string' ? `'${s}` : s;
    return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const head = ['SIP ID', 'Name', 'Department', 'Designation', ...cols.map((c) => r.labels[c]), 'Unpaid days', ...r.leaveTypes, 'Present', 'Score'];
  const line = (x: { sipId: string; name: string; department: string | null; designation: string | null; counts: ReportCounts; unpaidDays: number; leaveByType: Record<string, number>; score: number | null }) =>
    [x.sipId, x.name, x.department, x.designation, ...cols.map((c) => x.counts[c]), days(x.unpaidDays), ...r.leaveTypes.map((t) => x.leaveByType[t] ?? 0), x.counts.present, x.score].map(cell).join(',');
  const csv = [head.map(cell).join(','), ...rows.map(line)].join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `attendance-summary-${r.from}-to-${r.to}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}
