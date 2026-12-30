import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  attendanceApi,
  clock,
  entryOf,
  gradeOf,
  KIND_LABEL,
  KINDS,
  MANUAL_STATUSES,
  shiftText,
  STATUS_CELL,
  STATUS_LABEL,
  type DayEntry,
  type DayKind,
  type DaySheet,
  type ManualStatus,
  type PeopleFilter,
  type Choices,
} from '../../api/attendance';
import { EmptyState, ErrorState, FormError, ICON, Loading, toast } from '../../components/ui';
import { date } from '../../lib/format';

type Row = DaySheet['data'][number];

/** Move an ISO date by whole days. */
function shiftDate(day: string, n: number): string {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const same = (a: DayEntry, b: DayEntry) =>
  a.status === b.status && a.arrival === b.arrival && a.departure === b.departure && a.excused === b.excused && a.kind === b.kind && a.leaveTypeId === b.leaveTypeId && (a.note ?? '') === (b.note ?? '');

/** What "mark the rest" can set on everyone still empty. */
const FILLS: { label: string; entry: Partial<DayEntry> }[] = [
  { label: 'Present', entry: { status: 'present' } },
  { label: 'Weekly off', entry: { status: 'off', kind: 'weekly' } },
  { label: 'Holiday', entry: { status: 'off', kind: 'holiday' } },
  { label: 'Absent, no call no show', entry: { status: 'absent', kind: 'ncns' } },
];

/**
 * One shift day for everyone, the way the attendance sheet was kept: a row
 * per person with the time they came in and left. The status is worked out
 * from the times and the person's shift unless HR chooses one.
 */
export function DaySheetView({ manage, filter, onChoices }: { manage: boolean; filter: PeopleFilter; onChoices?: (c: Choices) => void }) {
  const qc = useQueryClient();
  const [day, setDay] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, DayEntry>>({});
  const sheet = useQuery({
    queryKey: ['attendance', 'day', day, filter],
    queryFn: () => attendanceApi.day({ day: day ?? '', ...filter }),
  });
  const data = sheet.data;
  const shown = day ?? data?.day ?? null;
  const tz = data?.settings.timeZone ?? 'Asia/Karachi';

  useEffect(() => {
    if (data) onChoices?.({ leads: data.leads, sittings: data.sittings });
  }, [data, onChoices]);

  // typed rows belong to one day
  useEffect(() => setEdits({}), [shown]);

  const saved = useMemo(() => {
    const m: Record<string, DayEntry> = {};
    for (const r of data?.data ?? []) m[r.sipId] = entryOf(r.day, tz);
    return m;
  }, [data, tz]);
  const changed = Object.entries(edits).filter(([sip, e]) => saved[sip] && !same(e, saved[sip]));

  const save = useMutation({
    mutationFn: () => attendanceApi.setDays(changed.map(([sipId, e]) => ({ sipId, day: shown!, ...e, note: e.note?.trim() || null }))),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['attendance'] });
      setEdits({});
      toast(`${r.days + r.cleared} ${r.days + r.cleared === 1 ? 'person' : 'people'} saved`);
    },
  });

  if (sheet.isLoading && !data) return <Loading />;
  if (sheet.error) return <ErrorState message={sheet.error.message} onRetry={() => sheet.refetch()} />;
  if (!data || !shown) return null;

  const entry = (r: Row) => edits[r.sipId] ?? saved[r.sipId];
  const set = (r: Row, patch: Partial<DayEntry>) => {
    const next = { ...entry(r), ...patch };
    // a kind or an approval that no longer fits the status goes with it
    if (!(next.status && KINDS[next.status]?.includes(next.kind as DayKind))) next.kind = null;
    if (!(next.status === null || next.status === 'late' || next.status === 'early_left')) next.excused = false;
    if (next.status !== 'leave') next.leaveTypeId = null;
    setEdits((e) => ({ ...e, [r.sipId]: next }));
  };
  const isEmpty = (r: Row) => {
    const e = entry(r);
    return !e.status && !e.arrival && !e.departure && r.day.calls === 0;
  };
  const emptyRows = data.data.filter(isEmpty);
  const fill = (f: Partial<DayEntry>) => {
    setEdits((e) => {
      const next = { ...e };
      for (const r of emptyRows) next[r.sipId] = { ...saved[r.sipId], excused: false, kind: null, leaveTypeId: null, ...f };
      return next;
    });
  };
  const future = shown >= data.today;
  const limit = data.settings.excusedPerMonth;

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="inline-flex items-center gap-1">
          <button className="btn-secondary px-2" onClick={() => setDay(shiftDate(shown, -1))} aria-label="The day before">
            <ChevronLeft {...ICON} />
          </button>
          <input type="date" className="input w-auto" value={shown} max={data.today} onChange={(e) => e.target.value && setDay(e.target.value)} aria-label="Shift day" />
          <button className="btn-secondary px-2" onClick={() => setDay(shiftDate(shown, 1))} disabled={future} aria-label="The day after">
            <ChevronRight {...ICON} />
          </button>
        </div>
        <p className="text-sm text-ink-2">
          {date(shown)}
          {shown === data.today && <span className="text-ink-3"> · today's shift</span>}
        </p>
        {manage && (
          <div className="flex flex-wrap items-center gap-3 sm:ml-auto">
            {emptyRows.length > 0 && (
              <select className="input w-auto" value="" onChange={(e) => e.target.value !== '' && fill(FILLS[Number(e.target.value)].entry)} aria-label="Mark everyone still empty">
                <option value="">Mark the {emptyRows.length} still empty as…</option>
                {FILLS.map((f, i) => (
                  <option key={f.label} value={i}>
                    {f.label}
                  </option>
                ))}
              </select>
            )}
            {changed.length > 0 && (
              <button className="btn-secondary" onClick={() => setEdits({})} disabled={save.isPending}>
                Discard
              </button>
            )}
            <button className="btn-primary" onClick={() => save.mutate()} disabled={!changed.length || save.isPending}>
              {changed.length ? `Save ${changed.length} ${changed.length === 1 ? 'change' : 'changes'}` : 'Saved'}
            </button>
          </div>
        )}
      </div>
      <FormError message={save.error?.message} />

      {data.data.length === 0 ? (
        <EmptyState title="Nobody to show" hint="No active employees match this filter on this day" />
      ) : (
        <div className="card mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-ink-3">
                <th className="border-b border-line px-4 py-2.5 font-normal">Employee</th>
                <th className="border-b border-line px-3 py-2.5 font-normal">Shift</th>
                <th className="border-b border-line px-3 py-2.5 font-normal">Came in</th>
                <th className="border-b border-line px-3 py-2.5 font-normal">Left</th>
                <th className="border-b border-line px-3 py-2.5 font-normal">Status</th>
                <th className="border-b border-line px-3 py-2.5 font-normal">Detail</th>
                <th className="border-b border-line px-3 py-2.5 font-normal">Note</th>
                <th className="border-b border-line px-3 py-2.5 pr-4 font-normal">Shows as</th>
              </tr>
            </thead>
            <tbody>
              {data.data.map((r) => {
                const e = entry(r);
                const dirty = !!edits[r.sipId] && !same(edits[r.sipId], saved[r.sipId]);
                const kinds = e.status ? KINDS[e.status] : undefined;
                const canExcuse = e.status === 'late' || e.status === 'early_left' || (e.status === null && !!(e.arrival || e.departure));
                const d = r.day;
                return (
                  <tr key={r.sipId} className={dirty ? 'bg-brand-soft/40' : 'hover:bg-raised'}>
                    <td className="border-b border-line px-4 py-2">
                      <Link to={`/employees/${encodeURIComponent(r.sipId)}`} className="block max-w-[220px] truncate text-ink hover:underline">
                        {r.name}
                      </Link>
                      <span className="num text-[11px] text-ink-3">
                        {r.sipId}
                        {r.department ? ` · ${r.department}` : ''}
                      </span>
                      {(r.managerName || r.sittingPlan) && (
                        <span className="block text-[11px] text-ink-3">{[r.managerName ? `Reports to ${r.managerName}` : '', r.sittingPlan ?? ''].filter(Boolean).join(' · ')}</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap border-b border-line px-3 py-2 text-xs text-ink-2">
                      {d.shift?.name && <span className="block text-ink">{d.shift.name}</span>}
                      {shiftText(d.shift)}
                    </td>
                    <td className="border-b border-line px-3 py-2">
                      <input type="time" className="input h-9 w-[132px]" value={e.arrival ?? ''} disabled={!manage} onChange={(ev) => set(r, { arrival: ev.target.value || null })} aria-label={`${r.name} came in`} />
                      {d.calls > 0 && <span className="mt-1 block text-[11px] text-ink-3">First call {clock(d.firstAt, tz)}</span>}
                    </td>
                    <td className="border-b border-line px-3 py-2">
                      <input type="time" className="input h-9 w-[132px]" value={e.departure ?? ''} disabled={!manage} onChange={(ev) => set(r, { departure: ev.target.value || null })} aria-label={`${r.name} left`} />
                      {d.calls > 0 && <span className="mt-1 block text-[11px] text-ink-3">Last call {clock(d.lastAt, tz)}</span>}
                    </td>
                    <td className="border-b border-line px-3 py-2">
                      <select className="input h-9 w-[160px]" value={e.status ?? ''} disabled={!manage} onChange={(ev) => set(r, { status: (ev.target.value || null) as ManualStatus | null })} aria-label={`${r.name} status`}>
                        <option value="">By the times</option>
                        {MANUAL_STATUSES.map((s) => (
                          <option key={s} value={s}>
                            {STATUS_LABEL[s]}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="border-b border-line px-3 py-2">
                      {kinds ? (
                        <select className="input h-9 w-[170px]" value={e.kind && kinds.includes(e.kind) ? e.kind : ''} disabled={!manage} onChange={(ev) => set(r, { kind: (ev.target.value || null) as DayKind | null })} aria-label={`${r.name} kind`}>
                          <option value="">Not said</option>
                          {kinds.map((k) => (
                            <option key={k} value={k}>
                              {KIND_LABEL[k]}
                            </option>
                          ))}
                        </select>
                      ) : e.status === 'leave' ? (
                        <select
                          className="input h-9 w-[170px]"
                          value={e.leaveTypeId ?? ''}
                          disabled={!manage}
                          onChange={(ev) => set(r, { leaveTypeId: ev.target.value ? Number(ev.target.value) : null })}
                          aria-label={`${r.name} kind of leave`}
                        >
                          <option value="">Not said</option>
                          {data.leaveTypes.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name}
                            </option>
                          ))}
                        </select>
                      ) : canExcuse ? (
                        <label className="inline-flex items-center gap-2 whitespace-nowrap text-xs text-ink-2" title="An approved late arrival or early leaving is not cut from pay">
                          <input type="checkbox" checked={e.excused} disabled={!manage} onChange={(ev) => set(r, { excused: ev.target.checked })} />
                          Approved
                        </label>
                      ) : (
                        <span className="text-ink-3">—</span>
                      )}
                    </td>
                    <td className="border-b border-line px-3 py-2">
                      <input className="input h-9 min-w-[160px]" value={e.note ?? ''} maxLength={300} disabled={!manage} placeholder="No note" onChange={(ev) => set(r, { note: ev.target.value || null })} aria-label={`${r.name} note`} />
                    </td>
                    <td className="whitespace-nowrap border-b border-line px-3 py-2 pr-4">
                      {dirty ? (
                        <span className="text-xs text-ink-3">Not saved</span>
                      ) : d.status ? (
                        <>
                          <span className={`inline-flex h-6 items-center rounded-md px-2 text-xs font-medium ${STATUS_CELL[d.status]}`}>
                            {STATUS_LABEL[d.status]}
                            {d.excused ? ', approved' : ''}
                          </span>
                          {(() => {
                            const said = [
                              d.sandwich ? 'Off day between absences' : '',
                              d.leaveType ?? '',
                              d.holidayName ?? (d.kind ? KIND_LABEL[d.kind] : ''),
                              d.lateMinutes ? `${d.lateMinutes} min late` : '',
                              d.earlyMinutes ? `left ${d.earlyMinutes} min early` : '',
                              d.score !== null ? `score ${d.score} (${gradeOf(d.score)})` : '',
                            ].filter(Boolean);
                            const over = d.excusedNo !== null && limit > 0 && d.excusedNo > limit;
                            return (
                              <>
                                {said.length > 0 && <span className="mt-1 block text-[11px] text-ink-3">{said.join(', ')}</span>}
                                {over && (
                                  <span className="mt-1 block text-[11px] text-warn">
                                    Approval no. {d.excusedNo} this month, the limit is {limit}
                                  </span>
                                )}
                              </>
                            );
                          })()}
                        </>
                      ) : (
                        <span className="text-ink-3">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-xs text-ink-3">
        A time after midnight belongs to the shift that began the evening before. Clear a row's times and status to hand the day back to the dialer.
      </p>
    </>
  );
}
