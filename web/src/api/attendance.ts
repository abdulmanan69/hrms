/** Typed fetchers for attendance. Paths are relative to /api/v1. */
import { api } from '../lib/api';

export type AttendanceStatus = 'present' | 'late' | 'early_left' | 'half_day' | 'absent' | 'leave' | 'off' | 'working';
export type ManualStatus = Exclude<AttendanceStatus, 'working'>;
export const MANUAL_STATUSES: ManualStatus[] = ['present', 'late', 'early_left', 'half_day', 'absent', 'leave', 'off'];

export interface AttendanceSettings {
  timeZone: string;
  dayStartsAt: string;
  shiftStart: string | null;
  lateAfterMinutes: number;
  earlyLeftMinutes: number;
  halfDayBelowHours: number;
  absentFor: 'dialer_agents' | 'everyone' | 'none';
  /** 5 marks when fewer than this many minutes late, 4 up to the late limit, then 0 */
  fullScoreBelowMinutes: number;
  /** off days between two absences count as absent */
  sandwich: boolean;
  /** approved lates and early leavings a month before it is flagged; 0 = no limit */
  excusedPerMonth: number;
}

/** What an off day or an absence was. */
export type DayKind = 'weekly' | 'alternate' | 'holiday' | 'trip' | 'ncns' | 'informed';
export const KINDS: Partial<Record<ManualStatus, DayKind[]>> = { off: ['weekly', 'alternate', 'holiday', 'trip'], absent: ['ncns', 'informed'] };
export const KIND_LABEL: Record<DayKind, string> = {
  weekly: 'Weekly off',
  alternate: 'Alternate off',
  holiday: 'Holiday',
  trip: 'Office trip',
  ncns: 'No call, no show',
  informed: 'Informed',
};

export interface DayShift {
  id: number | null;
  name: string | null;
  start: string;
  end: string | null;
}

export interface Shift {
  id: number;
  name: string;
  startsAt: string;
  endsAt: string;
  isDefault: boolean;
  /** people on it today */
  people: number;
}

/** What HR sets on a day. Times are HH:MM local; status null = judge by the times. */
export interface DayEntry {
  status: ManualStatus | null;
  arrival: string | null;
  departure: string | null;
  excused: boolean;
  kind: DayKind | null;
  /** on a leave day: which leave */
  leaveTypeId: number | null;
  note: string | null;
}

export interface PersonDay {
  day: string;
  status: AttendanceStatus | null;
  manual: boolean;
  /** the status HR chose; null when the day is judged from the times or the dialer */
  chosen: ManualStatus | null;
  note: string | null;
  firstAt: string | null;
  lastAt: string | null;
  calls: number;
  talkSec: number;
  lateMinutes: number | null;
  earlyMinutes: number | null;
  /** typed by HR */
  arrivalAt: string | null;
  departureAt: string | null;
  /** an approved late arrival or early leaving: not cut from pay */
  excused: boolean;
  kind: DayKind | null;
  shift: DayShift | null;
  /** punctuality marks for a day the person came in: 5, 4 or 0 */
  score: number | null;
  leaveTypeId: number | null;
  leaveType: string | null;
  holidayName: string | null;
  /** an approved day: which one of the person's month it is */
  excusedNo: number | null;
  /** an off day the sandwich rule counts as absent */
  sandwich: boolean;
}

/** The sheet's grade for a score: 5 = A, 4 = B, 0 = U. */
export const gradeOf = (score: number) => (score >= 5 ? 'A' : score >= 4 ? 'B' : 'U');

export interface Choices {
  leads: { sipId: string; name: string }[];
  sittings: string[];
}
export type PeopleFilter = {
  department?: number;
  q?: string;
  lead?: string;
  sitting?: string;
};

/** A row of the attendance sheet HR kept, as text. */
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
export interface ImportOutcome {
  dryRun: boolean;
  rows: number;
  days: number;
  people: string[];
  byNameDays: number;
  byStatus: Record<string, number>;
  leaveDaysCharged: number;
  unknown: { id: string; name: string; days: number }[];
  problems: { line: number; problem: string }[];
  problemCount: number;
}

export interface Totals {
  present: number;
  late: number;
  early_left: number;
  half_day: number;
  absent: number;
  leave: number;
  off: number;
  working: number;
  excused: number;
  scoreSum: number;
  scoreDays: number;
  calls: number;
  talkSec: number;
}

export interface GridRow {
  sipId: string;
  name: string;
  department: string | null;
  dateOfJoining: string;
  managerName?: string | null;
  sittingPlan?: string | null;
  totals: Totals;
  days: PersonDay[];
}

export interface Grid extends Choices {
  month: string;
  settings: AttendanceSettings;
  today: string;
  lastSync: string | null;
  data: GridRow[];
}

export interface DaySheet extends Choices {
  day: string;
  today: string;
  settings: AttendanceSettings;
  leaveTypes: { id: number; name: string }[];
  data: { sipId: string; name: string; department: string | null; dateOfJoining: string; managerName?: string | null; sittingPlan?: string | null; day: PersonDay }[];
}

export interface PersonMonth {
  month: string;
  person: { sipId: string; name: string; department: string | null };
  settings: AttendanceSettings;
  today: string;
  totals: Totals;
  days: PersonDay[];
}

export const REPORT_COLUMNS = ['present', 'latePaid', 'lateUnpaid', 'earlyPaid', 'earlyUnpaid', 'halfShift', 'absent', 'leave', 'off'] as const;
export type ReportColumn = (typeof REPORT_COLUMNS)[number];
export type ReportCounts = Record<ReportColumn, number>;
type ReportChoices = { leads: { sipId: string; name: string }[]; sittings: string[]; labels: Record<ReportColumn, string>; today: string };

export interface DayEndPerson {
  sipId: string;
  name: string;
  department: string | null;
  designation: string | null;
  column: ReportColumn;
  /** the words of the workbook: "Unpaid late arrival", "Casual Leave", "NCNS (unpaid)" */
  label: string;
  arrivalAt: string | null;
}

export interface DayEndReport extends ReportChoices {
  day: string;
  timeZone: string;
  totals: ReportCounts;
  /** people with nothing marked and nothing from the dialer yet */
  unmarked: number;
  attended: number;
  away: number;
  lateOrEarly: number;
  byDesignation: { designation: string; counts: ReportCounts }[];
  exceptions: DayEndPerson[];
  arrivals: DayEndPerson[];
}

export interface SummaryRow {
  sipId: string;
  name: string;
  department: string | null;
  designation: string | null;
  counts: ReportCounts;
  leaveByType: Record<string, number>;
  unpaidDays: number;
  score: number | null;
}

/** A date range added up for one day, one department or one designation. */
export interface GroupRow {
  key: string;
  people: number;
  counts: ReportCounts;
  unpaidDays: number;
}

export interface SummaryReport extends ReportChoices {
  from: string;
  to: string;
  byDate: GroupRow[];
  byDepartment: GroupRow[];
  byDesignation: GroupRow[];
  rows: SummaryRow[];
  totals: ReportCounts;
  unpaidDays: number;
  leaveTypes: string[];
  weights: { absent: number; halfShift: number; lateUnpaid: number; earlyUnpaid: number };
}

export const attendanceApi = {
  dayEnd: (q: { day?: string } & PeopleFilter) => api<DayEndReport>('/attendance/reports/day', { query: q }),
  summary: (q: { from: string; to: string } & PeopleFilter) => api<SummaryReport>('/attendance/reports/summary', { query: q }),
  grid: (q: { month: string } & PeopleFilter) => api<Grid>('/attendance', { query: q }),
  importSheet: (rows: SheetRow[], firstLine: number, dryRun: boolean) => api<ImportOutcome>('/attendance/import', { method: 'POST', body: { rows, firstLine, dryRun } }),
  person: (sipId: string, month: string) => api<PersonMonth>(`/attendance/people/${encodeURIComponent(sipId)}`, { query: { month } }),
  day: (q: { day: string } & PeopleFilter) => api<DaySheet>('/attendance/day', { query: q }),
  setDay: (sipId: string, day: string, body: Partial<DayEntry>) => api(`/attendance/people/${encodeURIComponent(sipId)}/${day}`, { method: 'PUT', body }),
  setDays: (days: ({ sipId: string; day: string } & DayEntry)[]) => api<{ ok: true; days: number; cleared: number; people: number }>('/attendance/days', { method: 'PUT', body: { days } }),
  shifts: () => api<{ data: Shift[] }>('/attendance/shifts'),
  addShift: (body: Omit<Shift, 'id' | 'people'>) => api<Shift>('/attendance/shifts', { method: 'POST', body }),
  saveShift: (id: number, body: Omit<Shift, 'id' | 'people'>) => api<Shift>(`/attendance/shifts/${id}`, { method: 'PUT', body }),
  removeShift: (id: number) => api(`/attendance/shifts/${id}`, { method: 'DELETE' }),
  giveShift: (id: number, body: { from: string; sipIds?: string[]; departmentId?: number; everyone?: boolean }) =>
    api<{ ok: true; people: number }>(`/attendance/shifts/${id}/people`, { method: 'POST', body }),
  clearDay: (sipId: string, day: string) => api(`/attendance/people/${encodeURIComponent(sipId)}/${day}`, { method: 'DELETE' }),
  settings: () => api<AttendanceSettings>('/attendance/settings'),
  saveSettings: (s: AttendanceSettings) => api<AttendanceSettings>('/attendance/settings', { method: 'PUT', body: s }),
};

export const STATUS_LABEL: Record<AttendanceStatus, string> = {
  present: 'Present',
  late: 'Late',
  early_left: 'Left early',
  half_day: 'Half day',
  absent: 'Absent',
  leave: 'Leave',
  off: 'Off',
  working: 'Working now',
};

/** One-letter mark for the month grid. */
export const STATUS_MARK: Record<AttendanceStatus, string> = {
  present: 'P',
  late: 'L',
  early_left: 'E',
  half_day: 'H',
  absent: 'A',
  leave: 'V',
  off: '',
  working: '•',
};

/** Cell classes per status: quiet neutrals, colour only where it means something. */
export const STATUS_CELL: Record<AttendanceStatus, string> = {
  present: 'bg-good-soft text-good',
  late: 'bg-warn-soft text-warn',
  early_left: 'bg-warn-soft text-warn',
  half_day: 'bg-warn-soft text-warn',
  absent: 'bg-bad-soft text-bad',
  leave: 'bg-brand-soft text-brand',
  off: 'bg-raised text-ink-3',
  working: 'bg-good-soft text-good',
};

/** "7h 40m" */
export function hoursMinutes(sec: number): string {
  const m = Math.round(sec / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}`;
}

/** Local clock time in the attendance time zone, "9:42 PM". */
export function clock(iso: string | null, timeZone: string): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
}

/** Local clock time for a time input, "21:42"; '' when there is none. */
export function clockInput(iso: string | null, timeZone: string): string {
  if (!iso) return '';
  return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
}

/** "7:50 PM – 5:00 AM" from a shift's HH:MM times. */
export function shiftText(s: { start: string; end: string | null } | null): string {
  if (!s) return 'No shift';
  const t = (x: string) => {
    const [h, m] = x.split(':').map(Number);
    return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
  };
  return s.end ? `${t(s.start)} – ${t(s.end)}` : `From ${t(s.start)}`;
}

/** The day as HR would type it again. */
export function entryOf(d: PersonDay, timeZone: string): DayEntry {
  return {
    status: d.chosen,
    arrival: clockInput(d.arrivalAt, timeZone) || null,
    departure: clockInput(d.departureAt, timeZone) || null,
    excused: d.excused,
    kind: d.chosen ? d.kind : null,
    leaveTypeId: d.chosen === 'leave' ? d.leaveTypeId : null,
    note: d.note,
  };
}

/** first → last call span in seconds */
export function spanSec(d: PersonDay): number {
  return d.firstAt && d.lastAt ? Math.max(0, (Date.parse(d.lastAt) - Date.parse(d.firstAt)) / 1000) : 0;
}
