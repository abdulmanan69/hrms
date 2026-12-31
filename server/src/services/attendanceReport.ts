/**
 * The attendance reports HR kept in the "Day End Stats" workbook, worked out
 * from the judged days:
 *
 *   day end   one shift day: a count per designation and status, everyone who
 *             was not simply present, and who arrived when
 *   summary   a date range: per person, how many half shifts, absences, late
 *             arrivals and early leavings (paid and unpaid apart), leave by
 *             kind, and the unpaid days they add up to
 *
 * A late arrival or early leaving HR approved is "paid"; the others are
 * "unpaid". Unpaid days follow the workbook: an absence is a day, a half
 * shift half a day, an unpaid late arrival or early leaving a quarter.
 */
import type { AttendanceStatus, DayKind } from './attendance.js';

export interface ReportDay {
  day: string;
  status: AttendanceStatus | null;
  excused: boolean;
  kind: DayKind | null;
  leaveType: string | null;
  holidayName: string | null;
  /** typed by HR */
  arrivalAt: string | null;
  /** first dialer activity */
  firstAt: string | null;
  score: number | null;
}

export interface ReportPerson {
  sipId: string;
  name: string;
  department: string | null;
  designation?: string | null;
}

export const REPORT_COLUMNS = ['present', 'latePaid', 'lateUnpaid', 'earlyPaid', 'earlyUnpaid', 'halfShift', 'absent', 'leave', 'off'] as const;
export type ReportColumn = (typeof REPORT_COLUMNS)[number];
export type ReportCounts = Record<ReportColumn, number>;

export const COLUMN_LABEL: Record<ReportColumn, string> = {
  present: 'Present',
  latePaid: 'Paid late arrival',
  lateUnpaid: 'Unpaid late arrival',
  earlyPaid: 'Paid early left',
  earlyUnpaid: 'Unpaid early left',
  halfShift: 'Half shift',
  absent: 'NCNS (unpaid)',
  leave: 'Leave',
  off: 'Off',
};

export const UNPAID_WEIGHT = { absent: 1, halfShift: 0.5, lateUnpaid: 0.25, earlyUnpaid: 0.25 } as const;

const zero = (): ReportCounts => ({ present: 0, latePaid: 0, lateUnpaid: 0, earlyPaid: 0, earlyUnpaid: 0, halfShift: 0, absent: 0, leave: 0, off: 0 });

/** The report column a judged day falls in; null for a day with no status yet. */
export function columnOf(d: Pick<ReportDay, 'status' | 'excused'>): ReportColumn | null {
  switch (d.status) {
    case 'present':
    case 'working':
      return 'present';
    case 'late':
      return d.excused ? 'latePaid' : 'lateUnpaid';
    case 'early_left':
      return d.excused ? 'earlyPaid' : 'earlyUnpaid';
    case 'half_day':
      return 'halfShift';
    case 'absent':
      return 'absent';
    case 'leave':
      return 'leave';
    case 'off':
      return 'off';
    default:
      return null;
  }
}

/** The words the workbook used for a day. */
export function labelOf(d: Pick<ReportDay, 'status' | 'excused' | 'kind' | 'leaveType' | 'holidayName'>): string {
  const col = columnOf(d);
  if (!col) return '';
  if (d.status === 'working') return 'Working';
  if (col === 'absent') return d.kind === 'informed' ? 'Informed absence (unpaid)' : COLUMN_LABEL.absent;
  if (col === 'leave') return d.leaveType ?? 'Leave';
  if (col === 'off') {
    if (d.holidayName) return d.holidayName;
    return d.kind === 'holiday' ? 'Holiday' : d.kind === 'alternate' ? 'Alternate off' : d.kind === 'trip' ? 'Trip' : 'Weekly off';
  }
  return COLUMN_LABEL[col];
}

export function unpaidDays(c: Pick<ReportCounts, 'absent' | 'halfShift' | 'lateUnpaid' | 'earlyUnpaid'>): number {
  return c.absent * UNPAID_WEIGHT.absent + c.halfShift * UNPAID_WEIGHT.halfShift + c.lateUnpaid * UNPAID_WEIGHT.lateUnpaid + c.earlyUnpaid * UNPAID_WEIGHT.earlyUnpaid;
}

const arrivalOf = (d: ReportDay) => d.arrivalAt ?? d.firstAt;
const NONE = 'No designation';

export interface DayEndRow extends ReportPerson {
  column: ReportColumn;
  label: string;
  arrivalAt: string | null;
}

/** One shift day: counts, the pivot per designation, the exceptions and the arrivals. */
export function dayEnd(rows: Array<{ person: ReportPerson; day: ReportDay }>) {
  const totals = zero();
  const pivot = new Map<string, ReportCounts>();
  const people: DayEndRow[] = [];
  let unmarked = 0;
  for (const { person, day } of rows) {
    const column = columnOf(day);
    if (!column) {
      unmarked++;
      continue;
    }
    totals[column]++;
    const key = person.designation ?? NONE;
    if (!pivot.has(key)) pivot.set(key, zero());
    pivot.get(key)![column]++;
    people.push({ ...person, column, label: labelOf(day), arrivalAt: arrivalOf(day) });
  }
  const byName = (a: DayEndRow, b: DayEndRow) => a.name.localeCompare(b.name);
  return {
    totals,
    unmarked,
    /** on the floor that day, whatever the hour */
    attended: totals.present + totals.latePaid + totals.lateUnpaid + totals.earlyPaid + totals.earlyUnpaid + totals.halfShift,
    away: totals.absent + totals.leave,
    lateOrEarly: totals.latePaid + totals.lateUnpaid + totals.earlyPaid + totals.earlyUnpaid,
    byDesignation: [...pivot].map(([designation, counts]) => ({ designation, counts })).sort((a, b) => a.designation.localeCompare(b.designation)),
    /** everyone who was not simply present, and not on an off day */
    exceptions: people.filter((p) => p.column !== 'present' && p.column !== 'off').sort((a, b) => REPORT_COLUMNS.indexOf(a.column) - REPORT_COLUMNS.indexOf(b.column) || byName(a, b)),
    /** who came in, earliest first; people with no time last */
    arrivals: people
      .filter((p) => p.column !== 'absent' && p.column !== 'leave' && p.column !== 'off')
      .sort((a, b) => (a.arrivalAt ?? '9').localeCompare(b.arrivalAt ?? '9') || byName(a, b)),
  };
}

export interface SummaryRow extends ReportPerson {
  counts: ReportCounts;
  /** leave days by kind of leave; a leave day with no kind is under "Leave" */
  leaveByType: Record<string, number>;
  unpaidDays: number;
  /** average punctuality marks of the days the person came in; null when there are none */
  score: number | null;
}

/** A date range, one row a person. Days before the person joined are left out. */
export function rangeSummary(people: Array<ReportPerson & { dateOfJoining?: string }>, days: Map<string, ReportDay[]>) {
  const totals = zero();
  const leaveTypes = new Set<string>();
  const rows: SummaryRow[] = people.map((p) => {
    const counts = zero();
    const leaveByType: Record<string, number> = {};
    let scoreSum = 0;
    let scoreDays = 0;
    for (const d of days.get(p.sipId) ?? []) {
      if (p.dateOfJoining && d.day < p.dateOfJoining) continue;
      const col = columnOf(d);
      if (!col) continue;
      counts[col]++;
      totals[col]++;
      if (col === 'leave') {
        const kind = d.leaveType ?? 'Leave';
        leaveByType[kind] = (leaveByType[kind] ?? 0) + 1;
        leaveTypes.add(kind);
      }
      if (d.score !== null) {
        scoreSum += d.score;
        scoreDays++;
      }
    }
    const { dateOfJoining: _joined, ...person } = p;
    return { ...person, counts, leaveByType, unpaidDays: unpaidDays(counts), score: scoreDays ? Math.round((scoreSum / scoreDays) * 100) / 100 : null };
  });
  return { rows, totals, unpaidDays: unpaidDays(totals), leaveTypes: [...leaveTypes].sort() };
}

export interface GroupRow {
  /** the department, the designation, or the day */
  key: string;
  /** people in the group; on a day, the people who had joined by then */
  people: number;
  counts: ReportCounts;
  unpaidDays: number;
}

const NO_DEPARTMENT = 'No department';

/**
 * The same date range added up three ways: a row a day, a row a department
 * and a row a designation (the role). Days before a person joined are left out.
 */
export function rangeGroups(people: Array<ReportPerson & { dateOfJoining?: string }>, days: Map<string, ReportDay[]>) {
  const byDate = new Map<string, { people: number; counts: ReportCounts }>();
  const byDepartment = new Map<string, { people: number; counts: ReportCounts }>();
  const byDesignation = new Map<string, { people: number; counts: ReportCounts }>();
  const group = (m: Map<string, { people: number; counts: ReportCounts }>, key: string) => {
    if (!m.has(key)) m.set(key, { people: 0, counts: zero() });
    return m.get(key)!;
  };
  for (const p of people) {
    const dep = group(byDepartment, p.department ?? NO_DEPARTMENT);
    const des = group(byDesignation, p.designation ?? NONE);
    dep.people++;
    des.people++;
    for (const d of days.get(p.sipId) ?? []) {
      if (p.dateOfJoining && d.day < p.dateOfJoining) continue;
      const on = group(byDate, d.day);
      on.people++;
      const col = columnOf(d);
      if (!col) continue;
      on.counts[col]++;
      dep.counts[col]++;
      des.counts[col]++;
    }
  }
  const rows = (m: Map<string, { people: number; counts: ReportCounts }>): GroupRow[] =>
    [...m].map(([key, g]) => ({ key, people: g.people, counts: g.counts, unpaidDays: unpaidDays(g.counts) })).sort((a, b) => a.key.localeCompare(b.key));
  return { byDate: rows(byDate), byDepartment: rows(byDepartment), byDesignation: rows(byDesignation) };
}
