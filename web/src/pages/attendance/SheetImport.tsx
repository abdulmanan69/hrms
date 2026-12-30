import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { attendanceApi, STATUS_LABEL, type AttendanceStatus, type ImportOutcome, type SheetRow } from '../../api/attendance';
import { FormError, Modal, toast } from '../../components/ui';
import { parseCsv } from '../employees/StaffImport';

/** How many sheet rows go to the server in one request. */
const PART = 1500;

const FIELDS: [RegExp, keyof SheetRow][] = [
  [/^date$/, 'date'],
  [/^(id|sipid|employeeid)$/, 'id'],
  [/^(name|employeename)$/, 'name'],
  [/^(shifttime|shift|shiftstart)$/, 'shift'],
  [/^(arrivaltime|arrival|camein|timein)$/, 'arrival'],
  [/^(departuretime|departure|left|timeout)$/, 'departure'],
  [/^(status|shiftstatus)$/, 'status'],
  [/^(comments?|note|remarks)$/, 'comment'],
];

/**
 * The attendance sheet as rows. The sheet has two blocks side by side, a
 * read-out copy and the block HR types into; the typed block is the one with
 * the ID column, so columns are read from its Date column on.
 */
export function sheetRows(text: string): { rows: SheetRow[]; missing: string[] } {
  const [head, ...body] = parseCsv(text);
  if (!head) return { rows: [], missing: ['a heading row'] };
  const keys = head.map((h) => h.toLowerCase().replace(/[^a-z]/g, ''));
  const idAt = keys.findIndex((k) => FIELDS[1][0].test(k));
  let from = 0;
  for (let i = 0; i <= (idAt < 0 ? -1 : idAt); i++) if (keys[i] === 'date') from = i;
  const at: Partial<Record<keyof SheetRow, number>> = {};
  keys.forEach((k, i) => {
    if (i < from) return;
    const f = FIELDS.find(([re]) => re.test(k))?.[1];
    if (f && at[f] === undefined) at[f] = i;
  });
  const missing = (['date', 'name', 'status'] as const).filter((f) => at[f] === undefined && !(f === 'name' && at.id !== undefined)).map((f) => (f === 'name' ? 'Name or ID' : f[0].toUpperCase() + f.slice(1)));

  // 3/4/2026 is March or April: the file tells which once a number above 12 shows up
  const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/;
  let monthFirst = false;
  if (at.date !== undefined) {
    for (const c of body) {
      const m = slash.exec((c[at.date] ?? '').trim());
      if (m && Number(m[2]) > 12) {
        monthFirst = true;
        break;
      }
      if (m && Number(m[1]) > 12) break;
    }
  }
  const rows = body.map((c) => {
    const r: SheetRow = {};
    for (const [f, i] of Object.entries(at) as [keyof SheetRow, number][]) r[f] = (c[i] ?? '').trim().slice(0, f === 'comment' ? 2000 : 400);
    const m = monthFirst && r.date ? slash.exec(r.date) : null;
    if (m) r.date = `${m[2]}/${m[1]}/${m[3]}`;
    return r;
  });
  return { rows, missing };
}

/** Several parts of one file as one outcome. */
function merge(a: ImportOutcome | null, b: ImportOutcome): ImportOutcome {
  if (!a) return b;
  const unknown = new Map(a.unknown.map((u) => [`${u.id}|${u.name.toLowerCase()}`, { ...u }]));
  for (const u of b.unknown) {
    const k = `${u.id}|${u.name.toLowerCase()}`;
    unknown.set(k, { ...u, days: (unknown.get(k)?.days ?? 0) + u.days });
  }
  const byStatus = { ...a.byStatus };
  for (const [k, n] of Object.entries(b.byStatus)) byStatus[k] = (byStatus[k] ?? 0) + n;
  return {
    dryRun: b.dryRun,
    rows: a.rows + b.rows,
    days: a.days + b.days,
    people: [...new Set([...a.people, ...b.people])],
    byNameDays: a.byNameDays + b.byNameDays,
    byStatus,
    leaveDaysCharged: a.leaveDaysCharged + b.leaveDaysCharged,
    unknown: [...unknown.values()],
    problems: [...a.problems, ...b.problems].slice(0, 200),
    problemCount: a.problemCount + b.problemCount,
  };
}

/** Add the attendance sheet HR kept: choose the file, see what it holds, then add it. */
export function SheetImportModal({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ name: string; rows: SheetRow[] } | null>(null);
  const [outcome, setOutcome] = useState<ImportOutcome | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (rows: SheetRow[], dryRun: boolean) => {
    setError(null);
    let all: ImportOutcome | null = null;
    try {
      for (let i = 0; i < rows.length; i += PART) {
        setProgress(`${dryRun ? 'Checking' : 'Adding'} rows ${i + 1} to ${Math.min(i + PART, rows.length)} of ${rows.length}`);
        // + 2: the heading row, and lines count from 1
        all = merge(all, await attendanceApi.importSheet(rows.slice(i, i + PART), i + 2, dryRun));
      }
      setOutcome(all);
      if (!dryRun) {
        qc.invalidateQueries({ queryKey: ['attendance'] });
        qc.invalidateQueries({ queryKey: ['leave'] });
        toast(`${all?.days ?? 0} days added`);
      }
    } catch (e) {
      setError(
        `${(e as Error).message}${all && !dryRun ? `. The rows before this part were added (${all.days} days); adding the file again is safe, a day is never added twice` : ''}`,
      );
    } finally {
      setProgress(null);
    }
  };

  const choose = async (f: File) => {
    setOutcome(null);
    setError(null);
    const { rows, missing } = sheetRows(await f.text());
    if (missing.length) return setError(`This file has no ${missing.join(', ')} column. Download the attendance tab as CSV and choose that file`);
    if (!rows.length) return setError('This file has no rows');
    setFile({ name: f.name, rows });
    await run(rows, true);
  };

  const done = !!outcome && !outcome.dryRun;
  const unknownDays = outcome?.unknown.reduce((n, u) => n + u.days, 0) ?? 0;

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={done ? `${outcome.days} days added` : 'Import the attendance sheet'}
      description={
        done
          ? `For ${outcome.people.length} people.${outcome.leaveDaysCharged ? ` ${outcome.leaveDaysCharged} leave days of this year were taken off leave balances.` : ''}`
          : 'One row per person per day: Date, ID, Name, Shift Time, Arrival Time, Departure Time, Status, Comments. Nothing is saved until you press Add'
      }
      footer={
        done ? (
          <button className="btn-primary" onClick={onClose}>
            Done
          </button>
        ) : (
          <>
            <button className="btn-secondary" onClick={onClose} disabled={!!progress}>
              Cancel
            </button>
            {outcome && file && (
              <button className="btn-primary" onClick={() => run(file.rows, false)} disabled={!!progress || outcome.days === 0}>
                Add {outcome.days} days
              </button>
            )}
          </>
        )
      }
    >
      <div className="space-y-4 text-sm">
        <input
          ref={input}
          type="file"
          accept=".csv,text/csv"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void choose(f);
            e.target.value = '';
          }}
        />
        {!done && (
          <div className="flex flex-wrap items-center gap-3">
            <button className="btn-secondary" onClick={() => input.current?.click()} disabled={!!progress}>
              {file ? 'Choose another file' : 'Choose the CSV file'}
            </button>
            {file && <span className="text-ink-2">{file.name}</span>}
          </div>
        )}
        {progress && <p className="text-ink-2">{progress}…</p>}
        <FormError message={error} />

        {outcome && (
          <>
            <p>
              {outcome.rows} rows read. <span className="font-medium">{outcome.days} days</span> for {outcome.people.length} people {done ? 'were added' : 'can be added'}
              {unknownDays > 0 && `; ${unknownDays} rows belong to ${outcome.unknown.length} people who are not in HR and are left out`}
              {outcome.problemCount > 0 && `; ${outcome.problemCount} rows cannot be read`}.
            </p>
            {Object.keys(outcome.byStatus).length > 0 && (
              <p className="text-ink-2">
                {Object.entries(outcome.byStatus)
                  .sort((a, b) => b[1] - a[1])
                  .map(([s, n]) => `${STATUS_LABEL[s as AttendanceStatus] ?? s} ${n}`)
                  .join(' · ')}
              </p>
            )}
            {outcome.byNameDays > 0 && (
              <p className="text-ink-2">{outcome.byNameDays} rows carry an ID that is not in HR and were matched by the person's name, from two months before their joining date on.</p>
            )}
            {!done && outcome.days > 0 && (
              <p className="text-xs text-ink-3">
                A day that was already set by hand is replaced by the file's row. Casual, medical and annual leave days of this calendar year are taken off the person's leave balance; earlier
                years are only recorded.
              </p>
            )}
            {outcome.unknown.length > 0 && (
              <details className="rounded-lg border border-line px-3 py-2">
                <summary className="cursor-pointer text-ink-2">People in the file who are not in HR ({outcome.unknown.length})</summary>
                <ul className="mt-2 max-h-56 space-y-0.5 overflow-y-auto text-xs text-ink-2">
                  {[...outcome.unknown]
                    .sort((a, b) => b.days - a.days)
                    .map((u) => (
                      <li key={`${u.id}|${u.name}`}>
                        {u.name || 'No name'} {u.id && <span className="num text-ink-3">{u.id}</span>} · {u.days} rows
                      </li>
                    ))}
                </ul>
              </details>
            )}
            {outcome.problems.length > 0 && (
              <details className="rounded-lg border border-line px-3 py-2">
                <summary className="cursor-pointer text-ink-2">Rows that cannot be read ({outcome.problemCount})</summary>
                <ul className="mt-2 max-h-56 space-y-0.5 overflow-y-auto text-xs text-ink-2">
                  {outcome.problems.map((p) => (
                    <li key={`${p.line}${p.problem}`}>
                      Line {p.line}: {p.problem}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
