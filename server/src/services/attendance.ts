/**
 * Attendance from the dialer, the same rules the CRM used (its migration 316):
 *
 *   A shift day runs from `dayStartsAt` local time to the same time the next
 *   day and is dated the day it began, so a 20:00 → 05:00 shift is one day.
 *   Systems such as the QA platform report, per person and shift day, the
 *   first and last call, the number of calls and talk time. HRMS keeps those
 *   facts and works the status out when it is read, so a rule change applies
 *   to past days too:
 *
 *     manual    HR set the day's status by hand: that wins
 *     times     HR typed the arrival and departure (biometric or by hand):
 *               they are used in place of the first and last call
 *     working   today's shift day, with calls so far (never judged yet)
 *     leave     approved leave covers the day and there were no calls
 *     half_day  arrival → departure (or first → last call) shorter than
 *               `halfDayBelowHours`
 *     late      arrival (or first call) more than `lateAfterMinutes` after the
 *               person's shift starts (only when a shift is known; no guessing)
 *     early_left  a typed departure more than `earlyLeftMinutes` before the
 *               shift ends; a last call is never read as leaving
 *     present   calls, none of the above
 *     off       weekend or public holiday (Leave settings), no calls
 *     absent    a past working day with no calls, for the people
 *               `absentFor` covers: 'dialer_agents' = anyone who dialed in
 *               the 30 days before, 'everyone' = every active employee,
 *               'none' = nobody
 *
 *   A late arrival or early leaving can be marked excused (the sheet's
 *   "Paid Late Arrival"): it stays on the record and is not cut from pay.
 *   An off day or an absence can carry a kind (weekly off, holiday, no show).
 *
 *   Each day a person came in carries the sheet's punctuality score: 5 when
 *   under `fullScoreBelowMinutes` late, 4 up to `lateAfterMinutes`, 0 beyond.
 *
 *   The sandwich rule (`sandwich`, off unless HR turns it on): off days and
 *   holidays that lie between two absences count as absent too.
 *
 *   Shifts (table `shifts`) are local start and end times. A person works the
 *   latest shift given to them on or before the day, else the company's
 *   default shift, else the old single `shiftStart` setting.
 */
import type { LeaveSettings } from './settings.js';
import { addDays, weekendOn } from '../lib/dates.js';

export type AttendanceStatus = 'present' | 'late' | 'early_left' | 'half_day' | 'absent' | 'leave' | 'off' | 'working';
export const MANUAL_STATUSES = ['present', 'late', 'early_left', 'half_day', 'absent', 'leave', 'off'] as const;
export type ManualStatus = (typeof MANUAL_STATUSES)[number];

/** What an off day or an absence was; the sheet's Weekly Off, Alternate Off, Extra Holiday, Office Trip, NCNS. */
export const DAY_KINDS = { off: ['weekly', 'alternate', 'holiday', 'trip'], absent: ['ncns', 'informed'] } as const;
export type DayKind = (typeof DAY_KINDS.off)[number] | (typeof DAY_KINDS.absent)[number];
export const KIND_LABEL: Record<DayKind, string> = {
  weekly: 'Weekly off',
  alternate: 'Alternate off',
  holiday: 'Holiday',
  trip: 'Office trip',
  ncns: 'No call, no show',
  informed: 'Informed',
};

/** The kind, when it fits the status; otherwise none. */
export function kindFor(status: string | null, kind: string | null | undefined): DayKind | null {
  if (!kind) return null;
  if (status === 'off' && (DAY_KINDS.off as readonly string[]).includes(kind)) return kind as DayKind;
  if (status === 'absent' && (DAY_KINDS.absent as readonly string[]).includes(kind)) return kind as DayKind;
  return null;
}

export interface AttendanceSettings {
  /** IANA zone the shift times are in */
  timeZone: string;
  /** HH:MM local; the shift-day boundary */
  dayStartsAt: string;
  /** HH:MM local the shift starts, for people with no shift of their own; null = their lateness is not judged */
  shiftStart: string | null;
  /** late when more than this many minutes after the shift start (20 = late from the 21st minute) */
  lateAfterMinutes: number;
  /** left early when the departure is more than this many minutes before the shift end */
  earlyLeftMinutes: number;
  halfDayBelowHours: number;
  absentFor: 'dialer_agents' | 'everyone' | 'none';
  /** the day scores 5 when the person is fewer than this many minutes late, 4 up to `lateAfterMinutes`, then 0 */
  fullScoreBelowMinutes: number;
  /** off days and holidays between two absences count as absent */
  sandwich: boolean;
  /** approved late arrivals and early leavings a person may have in a month before it is flagged; 0 = no limit */
  excusedPerMonth: number;
}

export const DEFAULT_ATTENDANCE: AttendanceSettings = {
  timeZone: 'Asia/Karachi',
  dayStartsAt: '12:00',
  shiftStart: null,
  lateAfterMinutes: 20,
  earlyLeftMinutes: 30,
  halfDayBelowHours: 4,
  absentFor: 'dialer_agents',
  fullScoreBelowMinutes: 15,
  sandwich: false,
  excusedPerMonth: 2,
};

/** Offset of `tz` from UTC at instant `at`, in minutes (Asia/Karachi → 300). */
export function tzOffsetMinutes(tz: string, at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60000);
}

/** The instant of local `day` `time` (HH:MM) in `tz`. */
export function zonedInstant(day: string, time: string, tz: string): Date {
  const [h, m] = time.split(':').map(Number);
  const wall = new Date(`${day}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`).getTime();
  // the wall time read as UTC, corrected by the zone's offset; checked once more for DST edges
  let at = wall - tzOffsetMinutes(tz, new Date(wall)) * 60000;
  at = wall - tzOffsetMinutes(tz, new Date(at)) * 60000;
  return new Date(at);
}

/** The shift day an instant belongs to. */
export function shiftDayOf(at: Date, s: Pick<AttendanceSettings, 'timeZone' | 'dayStartsAt'>): string {
  const local = new Date(at.getTime() + tzOffsetMinutes(s.timeZone, at) * 60000);
  const [h, m] = s.dayStartsAt.split(':').map(Number);
  const shifted = new Date(local.getTime() - (h * 60 + m) * 60000);
  return shifted.toISOString().slice(0, 10);
}

/** When shift day `day` is due to start (shiftStart may fall after midnight, i.e. on the next calendar day). */
export function dueAt(day: string, s: AttendanceSettings): Date | null {
  if (!s.shiftStart) return null;
  const onNextDate = s.shiftStart < s.dayStartsAt;
  return zonedInstant(onNextDate ? addDays(day, 1) : day, s.shiftStart, s.timeZone);
}

/** A shift's local times. */
export interface ShiftTimes {
  start: string;
  end: string | null;
}

/** A person's shift on one shift day, as instants. */
export interface ShiftWindow {
  start: Date | null;
  end: Date | null;
  /** the first call can be measured against the start (the shift begins inside the dialer's shift day) */
  dialer: boolean;
}

/**
 * The instants of a shift on `day`. A shift from the shifts table is dated
 * the calendar day it begins (20:00 → 05:00 and 08:00 → 16:00 alike); with
 * none, the old `shiftStart` setting applies and has no end.
 */
export function shiftWindow(day: string, shift: ShiftTimes | null, s: AttendanceSettings): ShiftWindow | null {
  if (!shift) {
    const start = dueAt(day, s);
    return start ? { start, end: null, dialer: true } : null;
  }
  const start = zonedInstant(day, shift.start, s.timeZone);
  const end = shift.end ? zonedInstant(shift.end > shift.start ? day : addDays(day, 1), shift.end, s.timeZone) : null;
  return { start, end, dialer: shift.start >= s.dayStartsAt };
}

/**
 * A typed clock time on shift day `day` as an instant. The same time exists
 * on `day` and on the next date: the one nearest `near` (the shift start or
 * end) is meant; with no shift, times before the day boundary are next-day.
 */
export function clockInstant(day: string, time: string, near: Date | null, s: Pick<AttendanceSettings, 'timeZone' | 'dayStartsAt'>): Date {
  const a = zonedInstant(day, time, s.timeZone);
  const b = zonedInstant(addDays(day, 1), time, s.timeZone);
  if (!near) return time >= s.dayStartsAt ? a : b;
  return Math.abs(a.getTime() - near.getTime()) <= Math.abs(b.getTime() - near.getTime()) ? a : b;
}

/** A typed departure: the first time the clock shows it after the arrival. */
export function departureInstant(day: string, time: string, arrival: Date | null, near: Date | null, s: Pick<AttendanceSettings, 'timeZone' | 'dayStartsAt'>): Date {
  if (!arrival) return clockInstant(day, time, near, s);
  for (let n = 0; n < 2; n++) {
    const at = zonedInstant(addDays(day, n), time, s.timeZone);
    if (at > arrival) return at;
  }
  return zonedInstant(addDays(day, 2), time, s.timeZone);
}

export interface DayFacts {
  firstAt: Date | null;
  lastAt: Date | null;
  calls: number;
  talkSec: number;
}

export interface DayInput {
  day: string;
  /** today's shift day: still in progress */
  today: string;
  facts: DayFacts | null;
  manual: { status: ManualStatus | null; note: string | null; arrivalAt?: Date | null; departureAt?: Date | null; excused?: boolean } | null;
  /** the person's shift that day; absent = the old `shiftStart` setting */
  shift?: ShiftWindow | null;
  onLeave: boolean;
  /** weekend or holiday */
  offDay: boolean;
  /** absentFor says this person can be absent on this day */
  expected: boolean;
}

export interface DayResult {
  status: AttendanceStatus | null;
  /** minutes after the shift start, when over 0 and both are known */
  lateMinutes: number | null;
  /** minutes a typed departure fell before the shift end, when over 0 */
  earlyMinutes: number | null;
  /** HR set the status or typed the times */
  manual: boolean;
  /** an approved late arrival or early leaving: not cut from pay */
  excused: boolean;
  /** punctuality marks for a day the person came in: 5, 4 or 0; null when there is nothing to measure */
  score: number | null;
}

/** The sheet's grade for a day's score. */
export const gradeOf = (score: number | null): 'A' | 'B' | 'U' | null => (score === null ? null : score >= 5 ? 'A' : score >= 4 ? 'B' : 'U');

export function judgeDay(i: DayInput, s: AttendanceSettings): DayResult {
  const m = i.manual;
  const arrival = m?.arrivalAt ?? null;
  const departure = m?.departureAt ?? null;
  const dialed = !!i.facts && i.facts.calls > 0 && !!i.facts.firstAt;
  const at = arrival ?? (dialed ? i.facts!.firstAt : null);
  const shift = i.shift === undefined ? shiftWindow(i.day, null, s) : i.shift;

  const minutes = (ms: number) => {
    const n = Math.floor(ms / 60000);
    return n > 0 ? n : null;
  };
  const measured = !!at && !!shift?.start && (!!arrival || shift.dialer);
  const lateMinutes = measured ? minutes(at!.getTime() - shift!.start!.getTime()) : null;
  const CAME: (AttendanceStatus | null)[] = ['present', 'late', 'early_left', 'half_day'];
  const scoreOf = (status: AttendanceStatus | null): number | null => {
    if (!CAME.includes(status)) return null;
    if (!measured) return status === 'late' ? 0 : null;
    const late = lateMinutes ?? 0;
    return late > s.lateAfterMinutes ? 0 : late >= s.fullScoreBelowMinutes ? 4 : 5;
  };
  const earlyMinutes = departure && shift?.end ? minutes(shift.end.getTime() - departure.getTime()) : null;
  const done = (status: AttendanceStatus | null, show = true): DayResult => ({
    status,
    lateMinutes: show ? lateMinutes : null,
    earlyMinutes: show ? earlyMinutes : null,
    manual: !!m,
    excused: !!m?.excused && (status === 'late' || status === 'early_left'),
    score: scoreOf(status),
  });

  if (m?.status) return done(m.status);
  const worked = !!at || !!departure;
  if (i.day > i.today) return done(null, false);
  // today's shift is judged once the person has left
  if (i.day === i.today && !departure) return done(worked ? 'working' : null, false);
  if (!worked) {
    if (i.onLeave) return done('leave');
    if (i.offDay) return done('off');
    return done(i.expected ? 'absent' : null);
  }
  // a typed arrival with no departure says nothing about the hours
  const out = departure ?? (arrival ? null : i.facts!.lastAt);
  if (at && out && (out.getTime() - at.getTime()) / 3_600_000 < s.halfDayBelowHours) return done('half_day');
  if (!arrival && !departure && !i.facts!.lastAt && 0 < s.halfDayBelowHours) return done('half_day');
  if (lateMinutes !== null && lateMinutes > s.lateAfterMinutes) return done('late');
  if (earlyMinutes !== null && earlyMinutes > s.earlyLeftMinutes) return done('early_left');
  return done('present');
}

/** Weekend or public holiday under the Leave settings; the weekend is the one in force on that date. */
export function isOffDay(day: string, leave: LeaveSettings): boolean {
  return offKindOf(day, leave) !== null;
}

/** What makes `day` an off day: a public holiday, the weekend, or nothing. */
export function offKindOf(day: string, leave: LeaveSettings): 'holiday' | 'weekly' | null {
  if (leave.holidays.includes(day)) return 'holiday';
  const dow = new Date(day + 'T00:00:00Z').getUTCDay();
  return weekendOn(leave, day).includes(dow) ? 'weekly' : null;
}

/**
 * The sandwich rule on one person's consecutive days: a run of off days the
 * rules gave (never ones HR marked) with an absence right before and right
 * after becomes absent. Returns the indexes it changed.
 */
export function sandwiched(days: { status: AttendanceStatus | null; manual: boolean }[]): number[] {
  const out: number[] = [];
  let i = 0;
  while (i < days.length) {
    if (days[i].status !== 'off' || days[i].manual) {
      i++;
      continue;
    }
    let j = i;
    while (j < days.length && days[j].status === 'off' && !days[j].manual) j++;
    if (i > 0 && j < days.length && days[i - 1].status === 'absent' && days[j].status === 'absent') for (let k = i; k < j; k++) out.push(k);
    i = j;
  }
  return out;
}

/** Merge several sources' facts for one person-day (two dialers, two accounts). */
export function mergeFacts(rows: DayFacts[]): DayFacts | null {
  if (!rows.length) return null;
  let firstAt: Date | null = null;
  let lastAt: Date | null = null;
  let calls = 0;
  let talkSec = 0;
  for (const r of rows) {
    if (r.firstAt && (!firstAt || r.firstAt < firstAt)) firstAt = r.firstAt;
    if (r.lastAt && (!lastAt || r.lastAt > lastAt)) lastAt = r.lastAt;
    calls += r.calls;
    talkSec += r.talkSec;
  }
  return { firstAt, lastAt, calls, talkSec };
}

export const STATUS_LABEL: Record<AttendanceStatus, string> = {
  present: 'Present',
  late: 'Late',
  early_left: 'Left early',
  half_day: 'Half day',
  absent: 'Absent',
  leave: 'Leave',
  off: 'Off',
  working: 'Working',
};
