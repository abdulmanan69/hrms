/**
 * Reading the attendance sheet HR kept (one row per person per day: Date, ID,
 * Name, Shift Time, Arrival Time, Departure Time, Status, Comments) into
 * attendance days. This file only understands the rows; matching people and
 * writing happen in routes/attendance.ts.
 *
 * The sheet's 14 statuses map onto a status plus a detail:
 *
 *   Present                    present
 *   Unpaid / Paid Late Arrival late, and approved when paid
 *   Unpaid / Paid Early Left   early_left, and approved when paid
 *   Half Shift                 half_day
 *   NCNS (Unpaid)              absent, no call no show
 *   Casual / Medical / Annual  leave, of that kind
 *   Weekly Off, Alternate Off, Extra Holiday, Office Trip   off, of that kind
 */
import { isISODate } from '../lib/dates.js';
import type { DayKind, ManualStatus } from './attendance.js';

export interface SheetRow {
  date?: string;
  id?: string;
  name?: string;
  shift?: string;
  arrival?: string;
  departure?: string;
  status?: string;
  comment?: string;
}

export type SheetLeave = 'casual' | 'medical' | 'annual';

export interface SheetDay {
  /** position in the file, from 1 */
  line: number;
  day: string;
  id: string;
  name: string;
  status: ManualStatus;
  excused: boolean;
  kind: DayKind | null;
  leave: SheetLeave | null;
  /** HH:MM */
  shiftStart: string | null;
  arrival: string | null;
  departure: string | null;
  note: string | null;
}

const STATUSES: Record<string, Pick<SheetDay, 'status' | 'excused' | 'kind' | 'leave'>> = {
  present: { status: 'present', excused: false, kind: null, leave: null },
  unpaidlatearrival: { status: 'late', excused: false, kind: null, leave: null },
  paidlatearrival: { status: 'late', excused: true, kind: null, leave: null },
  latearrival: { status: 'late', excused: false, kind: null, leave: null },
  unpaidearlyleft: { status: 'early_left', excused: false, kind: null, leave: null },
  paidearlyleft: { status: 'early_left', excused: true, kind: null, leave: null },
  earlyleft: { status: 'early_left', excused: false, kind: null, leave: null },
  halfshift: { status: 'half_day', excused: false, kind: null, leave: null },
  halfday: { status: 'half_day', excused: false, kind: null, leave: null },
  ncnsunpaid: { status: 'absent', excused: false, kind: 'ncns', leave: null },
  ncns: { status: 'absent', excused: false, kind: 'ncns', leave: null },
  absent: { status: 'absent', excused: false, kind: null, leave: null },
  casualleave: { status: 'leave', excused: false, kind: null, leave: 'casual' },
  medicalleave: { status: 'leave', excused: false, kind: null, leave: 'medical' },
  sickleave: { status: 'leave', excused: false, kind: null, leave: 'medical' },
  annualleave: { status: 'leave', excused: false, kind: null, leave: 'annual' },
  weeklyoff: { status: 'off', excused: false, kind: 'weekly', leave: null },
  alternateoff: { status: 'off', excused: false, kind: 'alternate', leave: null },
  extraholiday: { status: 'off', excused: false, kind: 'holiday', leave: null },
  holiday: { status: 'off', excused: false, kind: 'holiday', leave: null },
  officetrip: { status: 'off', excused: false, kind: 'trip', leave: null },
};

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = (n: number) => String(n).padStart(2, '0');

/** '2026-12-02', '2-Dec-26', '02 Dec 2026' or '2/12/2026' (day first) as YYYY-MM-DD; null when it is none of these. */
export function sheetDay(text: string | undefined): string | null {
  const t = (text ?? '').trim();
  if (!t) return null;
  let y: number, m: number, d: number;
  let hit = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
  if (hit) [y, m, d] = [Number(hit[1]), Number(hit[2]), Number(hit[3])];
  else if ((hit = /^(\d{1,2})[-\s/]([A-Za-z]{3})[A-Za-z]*[-\s/,]+(\d{2}|\d{4})$/.exec(t))) {
    m = MONTHS.indexOf(hit[2].toLowerCase()) + 1;
    [d, y] = [Number(hit[1]), Number(hit[3])];
  } else if ((hit = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(t))) [d, m, y] = [Number(hit[1]), Number(hit[2]), Number(hit[3])];
  else return null;
  if (y < 100) y += 2000;
  const iso = `${y}-${pad(m)}-${pad(d)}`;
  return m >= 1 && isISODate(iso) ? iso : null;
}

/**
 * '19:50', '19:50:00', '7:50 PM' or '7:50:00 pm' as HH:MM. Anything else is
 * no time: the sheet puts a date in the arrival cell to force a zero score.
 */
export function sheetClock(text: string | undefined): string | null {
  const hit = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp])?\.?[Mm]?\.?$/.exec((text ?? '').trim());
  if (!hit) return null;
  let h = Number(hit[1]);
  const min = Number(hit[2]);
  const half = hit[3]?.toLowerCase();
  if (half) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (half === 'p' ? 12 : 0);
  }
  return h <= 23 && min <= 59 ? `${pad(h)}:${pad(min)}` : null;
}

/** Each row understood, or the reason it cannot be used. `line` counts from `firstLine`. */
export function planSheetRows(rows: SheetRow[], firstLine = 1): { days: SheetDay[]; problems: { line: number; problem: string }[] } {
  const days: SheetDay[] = [];
  const problems: { line: number; problem: string }[] = [];
  rows.forEach((r, i) => {
    const line = firstLine + i;
    const id = (r.id ?? '').trim();
    const name = (r.name ?? '').trim().replace(/\s+/g, ' ');
    const statusText = (r.status ?? '').trim();
    // the sheet's formula rows and blank tail
    if (!id && !name && !statusText && !(r.date ?? '').trim()) return;
    const day = sheetDay(r.date);
    if (!day) return void problems.push({ line, problem: `The date "${(r.date ?? '').trim().slice(0, 30)}" is not a date` });
    if (!id && !name) return void problems.push({ line, problem: 'No ID and no name' });
    const status = STATUSES[statusText.toLowerCase().replace(/[^a-z]/g, '')];
    if (!status) return void problems.push({ line, problem: statusText ? `Unknown status "${statusText.slice(0, 40)}"` : 'No status' });
    const came = status.status === 'present' || status.status === 'late' || status.status === 'early_left' || status.status === 'half_day';
    days.push({
      line,
      day,
      id,
      name,
      ...status,
      shiftStart: sheetClock(r.shift),
      // times on a day the person did not come are the sheet's scoring trick, not times
      arrival: came ? sheetClock(r.arrival) : null,
      departure: came ? sheetClock(r.departure) : null,
      note: (r.comment ?? '').trim().slice(0, 300) || null,
    });
  });
  return { days, problems };
}

/** A name as it is compared: lower case, letters only, single spaces. */
export const nameKey = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
