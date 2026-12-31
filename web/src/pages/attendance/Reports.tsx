import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { attendanceApi, clock, KIND_LABEL, REPORT_COLUMNS, STATUS_LABEL, type DayEndPerson, type GroupRow, type PeopleFilter, type PersonDay, type ReportColumn, type ReportCounts, type SummaryReport } from '../../api/attendance';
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

type Range = { from: string; to: string; setFrom: (v: string) => void; setTo: (v: string) => void };
type GroupBy = 'date' | 'department' | 'role';

/** The reports HR kept in the Day End Stats workbook, and the same days by date, department, role and employee. */
export function ReportsView({ filter, onChoices }: Props) {
  const [tab, setTab] = useState<'day' | 'summary' | GroupBy | 'employee'>('day');
  // one range for every tab that covers more than a day
  const ym = currentMonth();
  const [from, setFrom] = useState(`${ym}-01`);
  const [to, setTo] = useState(lastDayOf(ym));
  const range: Range = { from, to, setFrom, setTo };
  return (
    <div>
      <Tabs
        tabs={[
          { value: 'day', label: 'Day end' },
          { value: 'summary', label: 'Summary' },
          { value: 'date', label: 'Date wise' },
          { value: 'department', label: 'Department' },
          { value: 'role', label: 'Role' },
          { value: 'employee', label: 'Employee' },
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === 'day' ? (
        <DayEnd filter={filter} onChoices={onChoices} />
      ) : tab === 'summary' ? (
        <Summary filter={filter} onChoices={onChoices} range={range} />
      ) : tab === 'employee' ? (
        <EmployeeDays filter={filter} />
      ) : (
        <Grouped filter={filter} onChoices={onChoices} range={range} by={tab} />
      )}
    </div>
  );
}

/** A spreadsheet cell: quoted when it must be, and never run as a formula. */
function csvCell(v: string | number | null): string {
  const s = v === null ? '' : String(v);
  // a leading =, +, - or @ would be run as a formula by a spreadsheet
  const safe = /^[=+\-@]/.test(s) && typeof v === 'string' ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function saveCsv(name: string, lines: Array<Array<string | number | null>>) {
  const csv = lines.map((l) => l.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function RangeBar({ range, children }: { range: Range; children?: React.ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-center gap-3">
      <input type="date" className="input w-auto" value={range.from} onChange={(e) => e.target.value && range.setFrom(e.target.value)} aria-label="From" />
      <span className="text-sm text-ink-3">to</span>
      <input type="date" className="input w-auto" value={range.to} onChange={(e) => e.target.value && range.setTo(e.target.value)} aria-label="To" />
      {children}
    </div>
  );
}

const GROUP_HEAD: Record<GroupBy, string> = { date: 'Date', department: 'Department', role: 'Role' };
const weekday = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-US', { weekday: 'short' });

/** The range a row a date, a row a department or a row a role (the designation). */
function Grouped({ filter, onChoices, range, by }: Props & { range: Range; by: GroupBy }) {
  const { from, to } = range;
  const ok = from <= to;
  const q = useQuery({ queryKey: ['attendance', 'report', 'summary', from, to, filter], queryFn: () => attendanceApi.summary({ from, to, ...filter }), enabled: ok });
  const r = q.data;
  useEffect(() => {
    if (r) onChoices?.({ leads: r.leads, sittings: r.sittings });
  }, [r, onChoices]);
  const marked = (g: GroupRow) => REPORT_COLUMNS.reduce((n, c) => n + g.counts[c], 0);
  const all = r ? (by === 'date' ? r.byDate : by === 'department' ? r.byDepartment : r.byDesignation) : [];
  // a day nobody is marked on has nothing to show
  const rows = by === 'date' ? all.filter((g) => marked(g) > 0) : all;
  const shown = r ? REPORT_COLUMNS.filter((c) => r.totals[c] > 0) : [];
  const name = (g: GroupRow) => (by === 'date' ? `${date(g.key)}, ${weekday(g.key)}` : g.key);
  const save = () =>
    r &&
    saveCsv(`attendance-by-${by}-${r.from}-to-${r.to}.csv`, [
      [GROUP_HEAD[by], 'People', ...shown.map((c) => r.labels[c]), 'Unpaid days'],
      ...rows.map((g) => [by === 'date' ? g.key : g.key, g.people, ...shown.map((c) => g.counts[c]), days(g.unpaidDays)]),
    ]);

  return (
    <div>
      <RangeBar range={range}>
        {r && rows.length > 0 && (
          <button className="btn-secondary ml-auto" onClick={save}>
            <Download {...ICON} className="text-ink-3" /> Download
          </button>
        )}
      </RangeBar>
      {!ok ? (
        <EmptyState title="The first day is after the last day" hint="Pick a range that runs forward" />
      ) : q.isLoading ? (
        <Loading />
      ) : q.error || !r ? (
        <ErrorState message={q.error?.message ?? 'Could not load the summary'} onRetry={() => q.refetch()} />
      ) : rows.length === 0 || shown.length === 0 ? (
        <EmptyState title="Nothing marked in these days" hint="Mark the days in the Day view, or wait for the dialer, and the summary fills in" />
      ) : (
        <>
          <div className="card overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-ink-3">
                  <th className={`${TH} pl-4`}>{GROUP_HEAD[by]}</th>
                  <th className={`${TH} text-right`}>People</th>
                  {shown.map((c) => (
                    <th key={c} className={`${TH} text-right`}>
                      {r.labels[c]}
                    </th>
                  ))}
                  <th className={`${TH} text-right`}>Unpaid days</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((g) => (
                  <tr key={g.key}>
                    <td className={`${TD} pl-4`}>{name(g)}</td>
                    <td className={`${TD} num text-right text-ink-2`}>{g.people}</td>
                    {shown.map((c) => (
                      <td key={c} className={`${TD} num text-right`}>
                        {dash(g.counts[c])}
                      </td>
                    ))}
                    <td className={`${TD} num text-right font-medium`}>{g.unpaidDays === 0 ? dash(0) : days(g.unpaidDays)}</td>
                  </tr>
                ))}
                <tr className="font-medium">
                  <td className="px-3 py-2.5 pl-4">Total</td>
                  <td className="num px-3 py-2.5 text-right">{by === 'date' ? '' : rows.reduce((n, g) => n + g.people, 0)}</td>
                  {shown.map((c) => (
                    <td key={c} className="num px-3 py-2.5 text-right">
                      {r.totals[c]}
                    </td>
                  ))}
                  <td className="num px-3 py-2.5 text-right">{days(r.unpaidDays)}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-ink-3">
            {by === 'date' ? 'A row a day: how many people had each status that day. ' : `A row a ${by}: the days its people had each status. `}
            Unpaid days = NCNS + half shifts ÷ 2 + (unpaid late arrivals + unpaid early leavings) ÷ 4.
          </p>
        </>
      )}
    </div>
  );
}

/** What a day was, in words. */
function dayText(d: PersonDay): string {
  if (!d.status) return 'Not marked';
  if (d.status === 'leave') return d.leaveType ?? 'Leave';
  if (d.status === 'off') return d.holidayName ?? (d.kind ? KIND_LABEL[d.kind] : 'Off');
  if (d.status === 'absent') return d.sandwich ? 'Absent (off day between absences)' : d.kind === 'informed' ? 'Absent, informed' : 'Absent';
  if ((d.status === 'late' || d.status === 'early_left') && d.excused) return `${STATUS_LABEL[d.status]}, approved`;
  return STATUS_LABEL[d.status];
}

/** One employee's month, a row a day. */
function EmployeeDays({ filter }: { filter: PeopleFilter }) {
  const [ym, setYm] = useState(currentMonth());
  const [sipId, setSipId] = useState('');
  const people = useQuery({ queryKey: ['attendance', 'report', 'summary', `${ym}-01`, lastDayOf(ym), filter], queryFn: () => attendanceApi.summary({ from: `${ym}-01`, to: lastDayOf(ym), ...filter }) });
  const list = people.data?.rows ?? [];
  const picked = list.some((p) => p.sipId === sipId) ? sipId : '';
  const q = useQuery({ queryKey: ['attendance', 'person', picked, ym], queryFn: () => attendanceApi.person(picked, ym), enabled: !!picked });
  const r = q.data;
  const tz = r?.settings.timeZone ?? 'UTC';
  const rows = (r?.days ?? []).filter((d) => d.day <= (r?.today ?? d.day) || d.status);
  const save = () =>
    r &&
    saveCsv(`attendance-${r.person.sipId}-${r.month}.csv`, [
      ['Date', 'Day', 'Status', 'Arrival', 'Departure', 'Late, minutes', 'Left early, minutes', 'Note'],
      ...rows.map((d) => [d.day, weekday(d.day), dayText(d), clock(d.arrivalAt ?? d.firstAt, tz), clock(d.departureAt ?? d.lastAt, tz), d.lateMinutes, d.earlyMinutes, d.note]),
    ]);

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <select className="input w-auto min-w-[16rem]" value={picked} onChange={(e) => setSipId(e.target.value)} aria-label="Employee">
          <option value="">{people.isLoading ? 'Loading people…' : 'Choose an employee'}</option>
          {list.map((p) => (
            <option key={p.sipId} value={p.sipId}>
              {p.name} ({p.sipId})
            </option>
          ))}
        </select>
        <input type="month" className="input w-auto" value={ym} onChange={(e) => e.target.value && setYm(e.target.value)} aria-label="Month" />
        {r && rows.length > 0 && (
          <button className="btn-secondary ml-auto" onClick={save}>
            <Download {...ICON} className="text-ink-3" /> Download
          </button>
        )}
      </div>
      {people.error ? (
        <ErrorState message={people.error.message} onRetry={() => people.refetch()} />
      ) : !picked ? (
        <EmptyState title="Choose an employee" hint="Their month shows a row a day: status, arrival, departure and the minutes late or early" />
      ) : q.isLoading ? (
        <Loading />
      ) : q.error || !r ? (
        <ErrorState message={q.error?.message ?? 'Could not load the days'} onRetry={() => q.refetch()} />
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-6">
            <Stat label="Present" value={r.totals.present + r.totals.working} />
            <Stat label="Late" value={r.totals.late} />
            <Stat label="Left early" value={r.totals.early_left} />
            <Stat label="Half day" value={r.totals.half_day} />
            <Stat label="Absent" value={r.totals.absent} />
            <Stat label="Leave" value={r.totals.leave} note={r.totals.excused ? `${r.totals.excused} late or early approved` : undefined} />
          </div>
          <div className="card mt-4 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-ink-3">
                  <th className={`${TH} pl-4`}>Date</th>
                  <th className={TH}>Status</th>
                  <th className={`${TH} text-right`}>Arrival</th>
                  <th className={`${TH} text-right`}>Departure</th>
                  <th className={`${TH} text-right`}>Late, min</th>
                  <th className={`${TH} text-right`}>Left early, min</th>
                  <th className={TH}>Note</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((d) => (
                  <tr key={d.day} className={d.status === 'off' ? 'text-ink-3' : ''}>
                    <td className={`${TD} whitespace-nowrap pl-4`}>
                      {date(d.day, true)} <span className="text-xs text-ink-3">{weekday(d.day)}</span>
                    </td>
                    <td className={`${TD} ${d.status === 'absent' ? 'text-bad' : ''}`}>{dayText(d)}</td>
                    <td className={`${TD} num text-right`}>{clock(d.arrivalAt ?? d.firstAt, tz)}</td>
                    <td className={`${TD} num text-right`}>{clock(d.departureAt ?? d.lastAt, tz)}</td>
                    <td className={`${TD} num text-right`}>{d.lateMinutes ? d.lateMinutes : <span className="text-ink-3">–</span>}</td>
                    <td className={`${TD} num text-right`}>{d.earlyMinutes ? d.earlyMinutes : <span className="text-ink-3">–</span>}</td>
                    <td className={`${TD} text-ink-2`}>{d.note ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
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

function Summary({ filter, onChoices, range }: Props & { range: Range }) {
  const { from, to } = range;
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
      <RangeBar range={range}>
        {r && rows.length > 0 && (
          <button className="btn-secondary ml-auto" onClick={() => download(r, rows)}>
            <Download {...ICON} className="text-ink-3" /> Download
          </button>
        )}
      </RangeBar>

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
  const head = ['SIP ID', 'Name', 'Department', 'Designation', ...cols.map((c) => r.labels[c]), 'Unpaid days', ...r.leaveTypes, 'Present', 'Score'];
  const line = (x: { sipId: string; name: string; department: string | null; designation: string | null; counts: ReportCounts; unpaidDays: number; leaveByType: Record<string, number>; score: number | null }) =>
    [x.sipId, x.name, x.department, x.designation, ...cols.map((c) => x.counts[c]), days(x.unpaidDays), ...r.leaveTypes.map((t) => x.leaveByType[t] ?? 0), x.counts.present, x.score];
  saveCsv(`attendance-summary-${r.from}-to-${r.to}.csv`, [head, ...rows.map(line)]);
}
