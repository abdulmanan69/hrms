/**
 * Attendance. Mounted at /api/v1/attendance.
 *
 *   GET    /attendance?month=&department=&q=      month grid: everyone, every shift day
 *   GET    /attendance/day?day=&department=&q=    one shift day: everyone, to mark the day
 *   GET    /attendance/people/:sipId?month=        one person's month (profile, self-service)
 *   PUT    /attendance/people/:sipId/:day          set a day by hand { status, arrival, departure, excused, kind, note }
 *   DELETE /attendance/people/:sipId/:day          hand the day back to the dialer
 *   PUT    /attendance/days                         set many days by hand in one go (a month's sheet)
 *   POST   /attendance/import                       rows of the attendance sheet HR kept (dry run first)
 *   GET    /attendance/settings, PUT …             shift-day rules
 *   GET    /attendance/shifts, POST, PUT /:id, DELETE /:id   named shifts
 *   POST   /attendance/shifts/:id/people           give a shift to people from a day
 *
 * Systems report dialer activity through /connect/:system/attendance; the
 * status each day shows is worked out here (services/attendance.ts).
 */
import type { FastifyInstance } from 'fastify';
import { and, asc, eq, gte, ilike, inArray, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/client.js';
import type { DbOrTx } from '../db/client.js';
import { attendanceDays, departments, designations, employeeShifts, employees, leaveApplications, leaveTypes, shifts } from '../db/schema.js';
import { assertCanReadEmployee, can, requirePermission } from '../auth/plugin.js';
import type { AuthContext } from '../auth/session.js';
import { writeAudit } from '../lib/audit.js';
import { addDays, isISODate, isMonth, monthBounds, todayISO } from '../lib/dates.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../lib/errors.js';
import { employeeNameSql } from '../services/people.js';
import { getSetting, setSetting } from '../services/settings.js';
import { appendLedger } from '../services/leaveLedger.js';
import { nameKey, planSheetRows, type SheetLeave } from '../services/attendanceImport.js';
import { COLUMN_LABEL, dayEnd, rangeGroups, rangeSummary, REPORT_COLUMNS, UNPAID_WEIGHT } from '../services/attendanceReport.js';
import {
  KIND_LABEL,
  MANUAL_STATUSES,
  STATUS_LABEL,
  clockInstant,
  departureInstant,
  judgeDay,
  kindFor,
  mergeFacts,
  offKindOf,
  sandwiched,
  shiftDayOf,
  shiftWindow,
  type AttendanceSettings,
  type AttendanceStatus,
  type DayFacts,
  type DayKind,
  type ManualStatus,
} from '../services/attendance.js';

const month = z.string().refine(isMonth, 'Month is YYYY-MM');
const isoDay = z.string().refine(isISODate, 'Date is YYYY-MM-DD');
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Times are HH:MM');
const settingsSchema = z.object({
  timeZone: z.string().refine((tz) => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, 'Unknown time zone'),
  dayStartsAt: hhmm,
  shiftStart: hhmm.nullable(),
  lateAfterMinutes: z.number().int().min(0).max(240),
  earlyLeftMinutes: z.number().int().min(0).max(600).default(30),
  fullScoreBelowMinutes: z.number().int().min(0).max(240).default(15),
  sandwich: z.boolean().default(false),
  excusedPerMonth: z.number().int().min(0).max(31).default(2),
  halfDayBelowHours: z.number().min(0).max(24),
  absentFor: z.enum(['dialer_agents', 'everyone', 'none']),
});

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
  /** typed by HR (biometric or by hand) */
  arrivalAt: string | null;
  departureAt: string | null;
  /** an approved late arrival or early leaving */
  excused: boolean;
  kind: DayKind | null;
  /** the shift the person worked that day */
  shift: DayShift | null;
  /** punctuality marks for a day the person came in: 5, 4 or 0 */
  score: number | null;
  /** a leave day HR marked: which leave */
  leaveTypeId: number | null;
  leaveType: string | null;
  /** the public holiday's name, on an off day that is one */
  holidayName: string | null;
  /** an approved day: which one of the person's month it is (3 = the third) */
  excusedNo: number | null;
  /** an off day the sandwich rule turned into an absence */
  sandwich: boolean;
}

export interface DayShift {
  id: number | null;
  name: string | null;
  start: string;
  end: string | null;
  /** the old single shift-start setting, which follows the dialer day */
  legacy?: boolean;
}

/** What HR may set on a day. A time is HH:MM local; null clears it. */
const dayBody = z.object({
  status: z.enum(MANUAL_STATUSES).nullable().optional(),
  arrival: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Times are HH:MM').nullable().optional(),
  departure: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Times are HH:MM').nullable().optional(),
  excused: z.boolean().optional(),
  kind: z.string().max(20).nullable().optional(),
  /** on a leave day: which leave it was */
  leaveTypeId: z.number().int().positive().nullable().optional(),
  note: z.string().trim().max(300).nullable().optional(),
});
type DayBody = z.infer<typeof dayBody>;

/** Each person's shift on a day: their own from that day back, else the default shift, else the old setting. */
export async function shiftFinder(tx: DbOrTx, sips: string[], to: string, s: AttendanceSettings): Promise<(sip: string, day: string) => DayShift | null> {
  const all = await tx.select().from(shifts);
  const byId = new Map(all.map((x) => [x.id, x]));
  const fallback = all.find((x) => x.isDefault) ?? null;
  const given = sips.length
    ? await tx
        .select({ sipId: employeeShifts.sipId, shiftId: employeeShifts.shiftId, fromDay: employeeShifts.fromDay })
        .from(employeeShifts)
        .where(and(inArray(employeeShifts.sipId, sips), lte(employeeShifts.fromDay, to)))
        .orderBy(asc(employeeShifts.fromDay))
    : [];
  const mine = new Map<string, { shiftId: number; fromDay: string }[]>();
  for (const g of given) mine.set(g.sipId, [...(mine.get(g.sipId) ?? []), g]);
  return (sip, day) => {
    let found = fallback;
    for (const g of mine.get(sip) ?? []) if (g.fromDay <= day) found = byId.get(g.shiftId) ?? found;
    if (found) return { id: found.id, name: found.name, start: found.startsAt, end: found.endsAt };
    return s.shiftStart ? { id: null, name: null, start: s.shiftStart, end: null, legacy: true } : null;
  };
}

const windowOf = (day: string, shift: DayShift | null, s: AttendanceSettings) => shiftWindow(day, shift && !shift.legacy ? shift : null, s);

/** The manual row for a day, or null when nothing is set (the day goes back to the dialer). */
function manualValues(d: DayBody, day: string, shift: DayShift | null, s: AttendanceSettings) {
  const w = windowOf(day, shift, s);
  const arrivalAt = d.arrival ? clockInstant(day, d.arrival, w?.start ?? null, s) : null;
  const departureAt = d.departure ? departureInstant(day, d.departure, arrivalAt, w?.end ?? null, s) : null;
  const status = d.status ?? null;
  if (!status && !arrivalAt && !departureAt) return null;
  if (arrivalAt && departureAt && departureAt.getTime() - arrivalAt.getTime() > 24 * 3_600_000) throw new ValidationError('Departure is more than a day after the arrival');
  return {
    status,
    arrivalAt,
    departureAt,
    // kept with no status too: the times may judge the day late or left early
    excused: !!d.excused && (status === null || status === 'late' || status === 'early_left'),
    kind: kindFor(status, d.kind),
    leaveTypeId: status === 'leave' ? (d.leaveTypeId ?? null) : null,
    note: d.note ?? null,
  };
}
type ManualValues = NonNullable<ReturnType<typeof manualValues>>;

/**
 * Writes days set by hand, and keeps leave balances in step: a leave day of a
 * paid type marked here takes one day off that balance, and gives it back
 * when the day is changed or cleared. Days before this calendar year are not
 * charged (their year's balance is closed), nor are days an approved leave
 * application already covers. `v` null hands the day back to the dialer.
 */
export async function saveDays(
  tx: DbOrTx,
  userId: number | null,
  items: { sipId: string; day: string; v: ManualValues | null; shiftStart?: string | null }[],
): Promise<{ saved: number; cleared: number; charged: number }> {
  if (!items.length) return { saved: 0, cleared: 0, charged: 0 };
  const sips = [...new Set(items.map((i) => i.sipId))];
  const days = items.map((i) => i.day).sort();
  const [firstDay, lastDay] = [days[0], days[days.length - 1]];
  const existing = new Map(
    (
      await tx
        .select()
        .from(attendanceDays)
        .where(and(inArray(attendanceDays.sipId, sips), gte(attendanceDays.day, firstDay), lte(attendanceDays.day, lastDay), eq(attendanceDays.source, 'manual')))
    ).map((r) => [`${r.sipId} ${r.day}`, r]),
  );
  const paid = new Set((await tx.select({ id: leaveTypes.id }).from(leaveTypes).where(eq(leaveTypes.isPaid, true))).map((t) => t.id));
  const onLeave = await tx
    .select({ sipId: leaveApplications.sipId, startDate: leaveApplications.startDate, endDate: leaveApplications.endDate })
    .from(leaveApplications)
    .where(and(inArray(leaveApplications.sipId, sips), eq(leaveApplications.status, 'approved'), lte(leaveApplications.startDate, lastDay), gte(leaveApplications.endDate, firstDay)));
  const yearStart = `${todayISO().slice(0, 4)}-01-01`;
  const stamp = Date.now();
  let n = 0;
  let charged = 0;

  const rows: (typeof attendanceDays.$inferInsert)[] = [];
  const cleared: { sipId: string; day: string }[] = [];
  for (const it of items) {
    const before = existing.get(`${it.sipId} ${it.day}`);
    const type = it.v?.status === 'leave' ? it.v.leaveTypeId : null;
    const charge =
      type != null && paid.has(type) && it.day >= yearStart && !onLeave.some((l) => l.sipId === it.sipId && l.startDate <= it.day && l.endDate >= it.day);
    const same = !!before?.leaveCharged && before.leaveTypeId === type && charge;
    if (before?.leaveCharged && before.leaveTypeId != null && !same) {
      await appendLedger(tx, { sipId: it.sipId, leaveTypeId: before.leaveTypeId, entryType: 'reversal', days: 1, entryDate: it.day, reference: `attendance:${it.day}:back:${stamp}:${n++}`, note: 'Attendance day changed', createdBy: userId });
    }
    if (charge && !same) {
      await appendLedger(tx, { sipId: it.sipId, leaveTypeId: type!, entryType: 'adjustment', days: -1, entryDate: it.day, reference: `attendance:${it.day}:${stamp}:${n++}`, note: 'Leave marked on the attendance sheet', createdBy: userId });
      charged++;
    }
    if (!it.v) cleared.push({ sipId: it.sipId, day: it.day });
    else rows.push({ sipId: it.sipId, day: it.day, source: 'manual', createdBy: userId, ...it.v, leaveCharged: charge, shiftStart: it.shiftStart ?? null });
  }
  for (let i = 0; i < rows.length; i += 500) {
    await tx
      .insert(attendanceDays)
      .values(rows.slice(i, i + 500))
      .onConflictDoUpdate({
        target: [attendanceDays.companyId, attendanceDays.sipId, attendanceDays.day, attendanceDays.source, attendanceDays.context],
        set: {
          status: sql`excluded.status`,
          note: sql`excluded.note`,
          arrivalAt: sql`excluded.arrival_at`,
          departureAt: sql`excluded.departure_at`,
          excused: sql`excluded.excused`,
          kind: sql`excluded.kind`,
          leaveTypeId: sql`excluded.leave_type_id`,
          leaveCharged: sql`excluded.leave_charged`,
          // a row that came with its own shift keeps it when HR edits the day
          shiftStart: sql`coalesce(excluded.shift_start, ${attendanceDays.shiftStart})`,
          createdBy: userId,
          updatedAt: new Date(),
        },
      });
  }
  for (const c of cleared) {
    await tx.delete(attendanceDays).where(and(eq(attendanceDays.sipId, c.sipId), eq(attendanceDays.day, c.day), eq(attendanceDays.source, 'manual')));
  }
  return { saved: rows.length, cleared: cleared.length, charged };
}

interface Person {
  sipId: string;
  name: string;
  department: string | null;
  dateOfJoining: string;
  /** team lead */
  managerSipId?: string | null;
  managerName?: string | null;
  sittingPlan?: string | null;
  designation?: string | null;
}

/** Every day of the range for these people, judged. */
export async function buildDays(tx: DbOrTx, people: Person[], from: string, to: string): Promise<Map<string, PersonDay[]>> {
  const out = new Map<string, PersonDay[]>();
  if (!people.length) return out;
  const sips = people.map((p) => p.sipId);
  const s = (await getSetting(tx, 'attendance')) as AttendanceSettings;
  const leaveRules = await getSetting(tx, 'leave');
  const today = shiftDayOf(new Date(), s);
  // a week either side, so the sandwich rule sees across the ends of the range
  const pad = s.sandwich ? 7 : 0;
  const first = addDays(from, -pad);
  const last = addDays(to, pad);
  const lookback = addDays(first, -31);
  const shiftOf = await shiftFinder(tx, sips, last, s);
  const typeName = new Map((await tx.select({ id: leaveTypes.id, name: leaveTypes.name }).from(leaveTypes)).map((t) => [t.id, t.name]));

  const rows = await tx
    .select()
    .from(attendanceDays)
    .where(and(inArray(attendanceDays.sipId, sips), gte(attendanceDays.day, lookback), lte(attendanceDays.day, last)));
  const leave = await tx
    .select({ sipId: leaveApplications.sipId, startDate: leaveApplications.startDate, endDate: leaveApplications.endDate, leaveTypeId: leaveApplications.leaveTypeId })
    .from(leaveApplications)
    .where(and(inArray(leaveApplications.sipId, sips), eq(leaveApplications.status, 'approved'), lte(leaveApplications.startDate, last), gte(leaveApplications.endDate, first)));

  const facts = new Map<string, DayFacts[]>();
  const manual = new Map<string, (typeof rows)[number]>();
  const dialed = new Map<string, string[]>(); // sip → days with calls, for "expected"
  const approved = new Map<string, string[]>(); // sip → days HR ticked approved, in order
  for (const r of rows) {
    const k = `${r.sipId} ${r.day}`;
    if (r.source === 'manual') {
      manual.set(k, r);
      if (r.excused) approved.set(r.sipId, [...(approved.get(r.sipId) ?? []), r.day]);
      continue;
    }
    if (r.calls > 0) dialed.set(r.sipId, [...(dialed.get(r.sipId) ?? []), r.day]);
    if (r.day < first) continue;
    facts.set(k, [...(facts.get(k) ?? []), { firstAt: r.firstAt, lastAt: r.lastAt, calls: r.calls, talkSec: r.talkSec }]);
  }
  for (const list of approved.values()) list.sort();
  const onLeave = (sip: string, day: string) => leave.some((l) => l.sipId === sip && l.startDate <= day && l.endDate >= day);

  for (const p of people) {
    const days: PersonDay[] = [];
    const myDialed = dialed.get(p.sipId) ?? [];
    const myApproved = approved.get(p.sipId) ?? [];
    for (let d = first; d <= last; d = addDays(d, 1)) {
      const k = `${p.sipId} ${d}`;
      const f = mergeFacts(facts.get(k) ?? []);
      const m = manual.get(k) ?? null;
      const before = d >= p.dateOfJoining;
      const expected =
        before &&
        (s.absentFor === 'everyone' || (s.absentFor === 'dialer_agents' && myDialed.some((x) => x < d && x >= addDays(d, -30))));
      // the shift written on the row (an imported sheet row) wins over the person's shift
      const shift: DayShift | null = m?.shiftStart ? { id: null, name: null, start: m.shiftStart, end: m.shiftEnd } : shiftOf(p.sipId, d);
      const offKind = offKindOf(d, leaveRules);
      const r = judgeDay(
        {
          day: d,
          today,
          facts: f,
          manual: m ? { status: m.status as ManualStatus | null, note: m.note, arrivalAt: m.arrivalAt, departureAt: m.departureAt, excused: m.excused } : null,
          onLeave: onLeave(p.sipId, d),
          offDay: offKind !== null,
          expected,
          shift: windowOf(d, shift, s),
        },
        s,
      );
      const judgedOff = r.status === 'off' && !m?.status;
      days.push({
        day: d,
        status: r.status,
        manual: r.manual,
        chosen: (m?.status as ManualStatus | null) ?? null,
        note: m?.note ?? null,
        firstAt: f?.firstAt?.toISOString() ?? null,
        lastAt: f?.lastAt?.toISOString() ?? null,
        calls: f?.calls ?? 0,
        talkSec: f?.talkSec ?? 0,
        lateMinutes: r.lateMinutes,
        earlyMinutes: r.earlyMinutes,
        arrivalAt: m?.arrivalAt?.toISOString() ?? null,
        departureAt: m?.departureAt?.toISOString() ?? null,
        excused: r.excused,
        kind: kindFor(r.status, m?.kind) ?? (judgedOff ? offKind : null),
        shift,
        score: r.score,
        leaveTypeId: r.status === 'leave' ? (m?.leaveTypeId ?? null) : null,
        // the kind HR marked on the day, else the kind of the approved application that covers it
        leaveType: r.status === 'leave' ? (typeName.get(m?.leaveTypeId ?? leave.find((l) => l.sipId === p.sipId && l.startDate <= d && l.endDate >= d)?.leaveTypeId ?? -1) ?? null) : null,
        holidayName: r.status === 'off' && leaveRules.holidays.includes(d) ? (leaveRules.holidayNames?.[d] ?? null) : null,
        excusedNo: r.excused ? myApproved.filter((x) => x.slice(0, 7) === d.slice(0, 7) && x <= d).length || 1 : null,
        sandwich: false,
      });
    }
    if (s.sandwich) for (const i of sandwiched(days)) days[i] = { ...days[i], status: 'absent', kind: null, holidayName: null, sandwich: true };
    out.set(p.sipId, pad ? days.filter((d) => d.day >= from && d.day <= to) : days);
  }
  return out;
}

export function totalsOf(days: PersonDay[]) {
  const t = { present: 0, late: 0, early_left: 0, half_day: 0, absent: 0, leave: 0, off: 0, working: 0, excused: 0, scoreSum: 0, scoreDays: 0, calls: 0, talkSec: 0 };
  for (const d of days) {
    if (d.status) t[d.status]++;
    if (d.excused) t.excused++;
    if (d.score !== null) {
      t.scoreSum += d.score;
      t.scoreDays++;
    }
    t.calls += d.calls;
    t.talkSec += d.talkSec;
  }
  return t;
}

/** Whose attendance the caller may see: everyone, their team and themselves, or only themselves. */
function scope(auth: AuthContext): SQL | undefined {
  if (can(auth, 'attendance.view')) return undefined;
  if (can(auth, 'team.view') && auth.sipId) return or(eq(employees.managerSipId, auth.sipId), eq(employees.sipId, auth.sipId));
  throw new ForbiddenError('Missing permission: attendance.view or team.view');
}

const personColumns = {
  sipId: employees.sipId,
  name: employeeNameSql,
  department: departments.name,
  dateOfJoining: employees.dateOfJoining,
  managerSipId: employees.managerSipId,
  sittingPlan: employees.sittingPlan,
  designation: designations.title,
};
const peopleFilter = {
  department: z.coerce.number().int().positive().optional(),
  q: z.string().trim().max(100).optional(),
  /** a team lead's SIP ID: only their reports */
  lead: z.string().trim().max(30).optional(),
  sitting: z.string().trim().max(60).optional(),
};

/** The active people the caller may see who had joined by `upTo`, with their team lead's name. */
async function peopleFor(auth: AuthContext, upTo: string, f: { department?: number; q?: string; lead?: string; sitting?: string }): Promise<Person[]> {
  const people = await db
    .select(personColumns)
    .from(employees)
    .leftJoin(departments, eq(employees.departmentId, departments.id))
    .leftJoin(designations, eq(employees.designationId, designations.id))
    .where(
      and(
        scope(auth),
        ne(employees.status, 'inactive'),
        lte(employees.dateOfJoining, upTo),
        f.department ? eq(employees.departmentId, f.department) : undefined,
        f.lead ? eq(employees.managerSipId, f.lead) : undefined,
        f.sitting ? eq(employees.sittingPlan, f.sitting) : undefined,
        f.q ? or(ilike(employeeNameSql, `%${f.q}%`), ilike(employees.sipId, `%${f.q}%`)) : undefined,
      ),
    )
    .orderBy(employeeNameSql);
  const leadIds = [...new Set(people.map((p) => p.managerSipId).filter((x): x is string => !!x))];
  const leadName = new Map(
    leadIds.length ? (await db.select({ sipId: employees.sipId, name: employeeNameSql }).from(employees).where(inArray(employees.sipId, leadIds))).map((l) => [l.sipId, l.name]) : [],
  );
  return people.map((p) => ({ ...p, managerName: p.managerSipId ? (leadName.get(p.managerSipId) ?? null) : null }));
}

/** The team leads and sitting plans to filter by, from the people the caller may see. */
async function filterChoices(auth: AuthContext): Promise<{ leads: { sipId: string; name: string }[]; sittings: string[] }> {
  const all = await db.select({ managerSipId: employees.managerSipId, sittingPlan: employees.sittingPlan }).from(employees).where(and(scope(auth), ne(employees.status, 'inactive')));
  const ids = [...new Set(all.map((p) => p.managerSipId).filter((x): x is string => !!x))];
  const leads = ids.length ? await db.select({ sipId: employees.sipId, name: employeeNameSql }).from(employees).where(inArray(employees.sipId, ids)).orderBy(employeeNameSql) : [];
  return { leads, sittings: [...new Set(all.map((p) => p.sittingPlan).filter((x): x is string => !!x))].sort() };
}

async function personOf(sipId: string): Promise<Person> {
  const [p] = await db
    .select({ sipId: employees.sipId, name: employeeNameSql, department: departments.name, dateOfJoining: employees.dateOfJoining })
    .from(employees)
    .leftJoin(departments, eq(employees.departmentId, departments.id))
    .where(eq(employees.sipId, sipId));
  if (!p) throw new NotFoundError('Employee not found');
  return p;
}

export async function attendanceRoutes(app: FastifyInstance): Promise<void> {
  const manage = { preHandler: requirePermission('attendance.manage') };

  app.get('/', async (req) => {
    const q = z.object({ month: month.default(todayISO().slice(0, 7)), ...peopleFilter }).parse(req.query);
    const { start, end } = monthBounds(q.month);
    const people = await peopleFor(req.auth, end, q);
    const days = await buildDays(db, people, start, end);
    const settings = await getSetting(db, 'attendance');
    const [{ lastSync }] = await db.select({ lastSync: sql<string | null>`max(${attendanceDays.updatedAt})` }).from(attendanceDays).where(ne(attendanceDays.source, 'manual'));
    return {
      month: q.month,
      settings,
      today: shiftDayOf(new Date(), settings as AttendanceSettings),
      lastSync,
      labels: STATUS_LABEL,
      ...(await filterChoices(req.auth)),
      data: people.map((p) => {
        const d = days.get(p.sipId) ?? [];
        return { ...p, totals: totalsOf(d), days: d };
      }),
    };
  });

  // One shift day for everyone: the sheet HR marks each day.
  app.get('/day', async (req) => {
    const settings = (await getSetting(db, 'attendance')) as AttendanceSettings;
    const today = shiftDayOf(new Date(), settings);
    const q = z.object({ day: z.string().refine(isISODate, 'Date is YYYY-MM-DD').default(today), ...peopleFilter }).parse(req.query);
    const people = await peopleFor(req.auth, q.day, q);
    const days = await buildDays(db, people, q.day, q.day);
    const leaveKinds = await db.select({ id: leaveTypes.id, name: leaveTypes.name }).from(leaveTypes).where(eq(leaveTypes.active, true)).orderBy(leaveTypes.sortOrder, leaveTypes.name);
    return { day: q.day, today, settings, leaveTypes: leaveKinds, ...(await filterChoices(req.auth)), data: people.map((p) => ({ ...p, day: days.get(p.sipId)![0] })) };
  });

  // The day end report of the workbook: counts per designation, the exceptions and the arrivals of one shift day.
  app.get('/reports/day', async (req) => {
    const settings = (await getSetting(db, 'attendance')) as AttendanceSettings;
    const today = shiftDayOf(new Date(), settings);
    const q = z.object({ day: isoDay.default(today), ...peopleFilter }).parse(req.query);
    const people = await peopleFor(req.auth, q.day, q);
    const days = await buildDays(db, people, q.day, q.day);
    return {
      day: q.day,
      today,
      timeZone: settings.timeZone,
      columns: REPORT_COLUMNS,
      labels: COLUMN_LABEL,
      ...(await filterChoices(req.auth)),
      ...dayEnd(people.map((p) => ({ person: { sipId: p.sipId, name: p.name, department: p.department, designation: p.designation ?? null }, day: days.get(p.sipId)![0] }))),
    };
  });

  // The summary of the workbook: per person over a date range, paid and unpaid apart, and the unpaid days.
  app.get('/reports/summary', async (req) => {
    const settings = (await getSetting(db, 'attendance')) as AttendanceSettings;
    const today = shiftDayOf(new Date(), settings);
    const q = z.object({ from: isoDay, to: isoDay, ...peopleFilter }).parse(req.query);
    if (q.from > q.to) throw new ValidationError('The first day is after the last day');
    if ((Date.parse(q.to) - Date.parse(q.from)) / 86_400_000 > 92) throw new ValidationError('A summary covers at most 93 days');
    const people = await peopleFor(req.auth, q.to, q);
    const days = await buildDays(db, people, q.from, q.to);
    return {
      from: q.from,
      to: q.to,
      today,
      columns: REPORT_COLUMNS,
      labels: COLUMN_LABEL,
      weights: UNPAID_WEIGHT,
      ...(await filterChoices(req.auth)),
      ...rangeSummary(
        people.map((p) => ({ sipId: p.sipId, name: p.name, department: p.department, designation: p.designation ?? null, dateOfJoining: p.dateOfJoining })),
        days,
      ),
      // the same days a row a date, a row a department and a row a designation
      ...rangeGroups(
        people.map((p) => ({ sipId: p.sipId, name: p.name, department: p.department, designation: p.designation ?? null, dateOfJoining: p.dateOfJoining })),
        days,
      ),
    };
  });

  app.get('/people/:sipId', async (req) => {
    const { sipId } = z.object({ sipId: z.string().min(1) }).parse(req.params);
    const q = z.object({ month: month.default(todayISO().slice(0, 7)) }).parse(req.query);
    if (sipId !== req.auth.sipId && !can(req.auth, 'attendance.view')) {
      if (!can(req.auth, 'team.view')) throw new ForbiddenError('Missing permission: attendance.view');
      await assertCanReadEmployee(req.auth, sipId);
    }
    const p = await personOf(sipId);
    const { start, end } = monthBounds(q.month);
    const days = (await buildDays(db, [p], start, end)).get(sipId) ?? [];
    const settings = await getSetting(db, 'attendance');
    return { month: q.month, person: p, settings, today: shiftDayOf(new Date(), settings as AttendanceSettings), totals: totalsOf(days), days };
  });

  app.put('/people/:sipId/:day', manage, async (req) => {
    const { sipId, day } = z.object({ sipId: z.string().min(1), day: z.string().refine(isISODate, 'Date is YYYY-MM-DD') }).parse(req.params);
    const body = dayBody.parse(req.body);
    const p = await personOf(sipId);
    const s = (await getSetting(db, 'attendance')) as AttendanceSettings;
    const v = manualValues(body, day, (await shiftFinder(db, [sipId], day, s))(sipId, day), s);
    if (!v) throw new ValidationError('Choose a status or type the arrival time');
    const [before] = await db.select().from(attendanceDays).where(and(eq(attendanceDays.sipId, sipId), eq(attendanceDays.day, day), eq(attendanceDays.source, 'manual')));
    await db.transaction((tx) => saveDays(tx, req.auth.userId, [{ sipId, day, v }]));
    const said = [
      v.status ? `to ${STATUS_LABEL[v.status].toLowerCase()}` : 'by the times',
      v.kind ? KIND_LABEL[v.kind].toLowerCase() : '',
      v.excused ? 'excused' : '',
      body.arrival ? `in ${body.arrival}` : '',
      body.departure ? `out ${body.departure}` : '',
    ]
      .filter(Boolean)
      .join(', ');
    await writeAudit(db, req, {
      action: 'update',
      entity: 'attendance_day',
      entityId: `${sipId}:${day}`,
      summary: `set ${p.name}'s attendance on ${day} ${said}${v.note ? ` (${v.note})` : ''}`,
      before: before ? { status: before.status, note: before.note, arrivalAt: before.arrivalAt, departureAt: before.departureAt, excused: before.excused, kind: before.kind } : null,
      after: { sipId, day, ...v },
    });
    return { ok: true };
  });

  app.delete('/people/:sipId/:day', manage, async (req) => {
    const { sipId, day } = z.object({ sipId: z.string().min(1), day: z.string().refine(isISODate, 'Date is YYYY-MM-DD') }).parse(req.params);
    const p = await personOf(sipId);
    const gone = await db.select().from(attendanceDays).where(and(eq(attendanceDays.sipId, sipId), eq(attendanceDays.day, day), eq(attendanceDays.source, 'manual')));
    await db.transaction((tx) => saveDays(tx, req.auth.userId, [{ sipId, day, v: null }]));
    if (gone.length) {
      await writeAudit(db, req, {
        action: 'update',
        entity: 'attendance_day',
        entityId: `${sipId}:${day}`,
        summary: `handed ${p.name}'s attendance on ${day} back to the dialer`,
        before: { status: gone[0].status, note: gone[0].note, arrivalAt: gone[0].arrivalAt, departureAt: gone[0].departureAt, excused: gone[0].excused, kind: gone[0].kind },
        after: null,
      });
    }
    return { ok: true };
  });

  // A whole sheet at once: every day is set by hand, as PUT …/:day does, in one
  // transaction and with one audit entry. People the company does not have are
  // refused before anything is written. A day with no status and no times is
  // handed back to the dialer.
  app.put('/days', manage, async (req) => {
    const body = z
      .object({
        days: z
          .array(
            dayBody.extend({
              sipId: z.string().min(1),
              day: z.string().refine(isISODate, 'Date is YYYY-MM-DD'),
            }),
          )
          .min(1)
          .max(5000),
      })
      .parse(req.body);
    const sips = [...new Set(body.days.map((d) => d.sipId))];
    const known = new Set((await db.select({ sipId: employees.sipId }).from(employees).where(inArray(employees.sipId, sips))).map((r) => r.sipId));
    const unknown = sips.filter((s) => !known.has(s));
    if (unknown.length) throw new NotFoundError(`No employee with ID ${unknown.slice(0, 10).join(', ')}`);
    // the last row wins when a person-day comes twice
    const asked = [...new Map(body.days.map((d) => [`${d.sipId} ${d.day}`, d])).values()];
    const s = (await getSetting(db, 'attendance')) as AttendanceSettings;
    const lastDay = asked.reduce((m, d) => (d.day > m ? d.day : m), asked[0].day);
    const shiftOf = await shiftFinder(db, sips, lastDay, s);
    const items = asked.map((d) => ({ sipId: d.sipId, day: d.day, v: manualValues(d, d.day, shiftOf(d.sipId, d.day), s) }));
    let done = { saved: 0, cleared: 0, charged: 0 };
    await db.transaction(async (tx) => {
      done = await saveDays(tx, req.auth.userId, items);
      const days = asked.map((d) => d.day).sort();
      await writeAudit(tx, req, {
        action: 'update',
        entity: 'attendance_day',
        entityId: `${days[0]}..${days[days.length - 1]}`,
        summary:
          days[0] === days[days.length - 1]
            ? `marked attendance on ${days[0]} for ${sips.length} people`
            : `set ${asked.length} attendance days by hand for ${sips.length} people (${days[0]} to ${days[days.length - 1]})`,
        before: null,
        after: { days: done.saved, cleared: done.cleared, people: sips.length, from: days[0], to: days[days.length - 1] },
      });
    });
    return { ok: true, days: done.saved, cleared: done.cleared, people: sips.length };
  });

  // Rows of the attendance sheet HR kept. The caller sends the file in parts;
  // `dryRun` (the default) only says what would happen. People are matched by
  // ID, then by name; rows for people the company does not have are left out
  // and listed. A day that already has a hand-set row is replaced.
  app.post('/import', manage, async (req) => {
    const text = z.string().max(400).optional();
    const body = z
      .object({
        dryRun: z.boolean().default(true),
        /** the file line of the first row, for messages */
        firstLine: z.number().int().min(1).default(1),
        rows: z.array(z.object({ date: text, id: text, name: text, shift: text, arrival: text, departure: text, status: text, comment: z.string().max(2000).optional() })).min(1).max(2000),
      })
      .parse(req.body);
    const { days: planned, problems } = planSheetRows(body.rows, body.firstLine);
    const s = (await getSetting(db, 'attendance')) as AttendanceSettings;
    const today = shiftDayOf(new Date(), s);

    const staff = await db.select({ sipId: employees.sipId, firstName: employees.firstName, lastName: employees.lastName, name: employeeNameSql, dateOfJoining: employees.dateOfJoining }).from(employees);
    const byId = new Map(staff.map((p) => [p.sipId.toLowerCase(), p]));
    const byName = new Map<string, (typeof staff)[number] | null>();
    for (const p of staff) {
      for (const k of new Set([nameKey(p.name), nameKey(`${p.firstName} ${p.lastName}`)])) byName.set(k, byName.has(k) ? null : p); // null = two people share the name
    }
    const types = await db.select({ id: leaveTypes.id, name: leaveTypes.name }).from(leaveTypes).where(eq(leaveTypes.active, true));
    const typeFor: Record<SheetLeave, number | null> = {
      casual: types.find((t) => /casual/i.test(t.name))?.id ?? null,
      medical: types.find((t) => /sick|medical/i.test(t.name))?.id ?? null,
      annual: types.find((t) => /annual|vacation|earned/i.test(t.name))?.id ?? null,
    };

    const unknown = new Map<string, { id: string; name: string; days: number }>();
    const byStatus: Record<string, number> = {};
    const matched = new Set<string>();
    let byNameDays = 0;
    // the last row wins when a person-day comes twice, as in the sheet
    const items = new Map<string, { sipId: string; day: string; v: ManualValues; shiftStart: string | null }>();
    for (const d of planned) {
      const known = d.id ? byId.get(d.id.toLowerCase()) : undefined;
      // by name only from about the person's joining (training comes before it): an earlier row is someone else of that name
      const named = known ? undefined : byName.get(nameKey(d.name));
      const p = known ?? (named && d.day >= addDays(named.dateOfJoining, -60) ? named : null);
      if (p && !known) byNameDays++;
      if (!p) {
        const k = `${d.id}|${nameKey(d.name)}`;
        unknown.set(k, { id: d.id, name: d.name, days: (unknown.get(k)?.days ?? 0) + 1 });
        continue;
      }
      if (d.day > today) {
        problems.push({ line: d.line, problem: `${d.day} is in the future` });
        continue;
      }
      const w = shiftWindow(d.day, d.shiftStart ? { start: d.shiftStart, end: null } : null, s);
      const arrivalAt = d.arrival ? clockInstant(d.day, d.arrival, w?.start ?? null, s) : null;
      let departureAt = d.departure ? departureInstant(d.day, d.departure, arrivalAt, null, s) : null;
      if (arrivalAt && departureAt && departureAt.getTime() - arrivalAt.getTime() > 24 * 3_600_000) departureAt = null;
      matched.add(p.sipId);
      byStatus[d.status] = (byStatus[d.status] ?? 0) + 1;
      items.set(`${p.sipId} ${d.day}`, {
        sipId: p.sipId,
        day: d.day,
        shiftStart: d.shiftStart,
        v: { status: d.status, arrivalAt, departureAt, excused: d.excused, kind: d.kind, leaveTypeId: d.leave ? typeFor[d.leave] : null, note: d.note },
      });
    }

    let written = { saved: 0, cleared: 0, charged: 0 };
    if (!body.dryRun && items.size) {
      await db.transaction(async (tx) => {
        written = await saveDays(tx, req.auth.userId, [...items.values()]);
        const all = [...items.values()].map((i) => i.day).sort();
        await writeAudit(tx, req, {
          action: 'import',
          entity: 'attendance_day',
          entityId: `${all[0]}..${all[all.length - 1]}`,
          summary: `added ${written.saved} attendance days from the attendance sheet for ${matched.size} people (${all[0]} to ${all[all.length - 1]})`,
          before: null,
          after: { days: written.saved, people: matched.size, from: all[0], to: all[all.length - 1], leaveDaysCharged: written.charged },
        });
      });
    }
    return {
      dryRun: body.dryRun,
      rows: body.rows.length,
      days: items.size,
      people: [...matched],
      /** rows matched by the person's name because the ID in the file is not theirs in HR */
      byNameDays,
      byStatus,
      leaveDaysCharged: written.charged,
      unknown: [...unknown.values()],
      problems: problems.slice(0, 200),
      problemCount: problems.length,
    };
  });

  app.get('/settings', async () => getSetting(db, 'attendance'));

  app.put('/settings', manage, async (req) => {
    const body = settingsSchema.parse(req.body);
    const before = await getSetting(db, 'attendance');
    await setSetting(db, 'attendance', body, req.auth.userId);
    await writeAudit(db, req, { action: 'update', entity: 'settings', entityId: 'attendance', summary: 'changed the attendance rules', before, after: body });
    return body;
  });

  /* ---------------------------------------------------------------- */
  /* Shifts                                                             */
  /* ---------------------------------------------------------------- */

  const shiftBody = z.object({ name: z.string().trim().min(1).max(60), startsAt: hhmm, endsAt: hhmm, isDefault: z.boolean().default(false) });
  const shiftId = z.object({ id: z.coerce.number().int().positive() });
  const sameName = (e: unknown) => (e as { code?: string; cause?: { code?: string } })?.code === '23505' || (e as { cause?: { code?: string } })?.cause?.code === '23505';

  // every shift, with how many people work it today
  app.get('/shifts', async () => {
    const s = (await getSetting(db, 'attendance')) as AttendanceSettings;
    const today = shiftDayOf(new Date(), s);
    const all = await db.select().from(shifts).orderBy(asc(shifts.startsAt), asc(shifts.name));
    const staff = await db.select({ sipId: employees.sipId }).from(employees).where(ne(employees.status, 'inactive'));
    const shiftOf = await shiftFinder(db, staff.map((p) => p.sipId), today, s);
    const people = new Map<number, number>();
    for (const p of staff) {
      const id = shiftOf(p.sipId, today)?.id;
      if (id != null) people.set(id, (people.get(id) ?? 0) + 1);
    }
    return { data: all.map((x) => ({ id: x.id, name: x.name, startsAt: x.startsAt, endsAt: x.endsAt, isDefault: x.isDefault, people: people.get(x.id) ?? 0 })) };
  });

  app.post('/shifts', manage, async (req) => {
    const body = shiftBody.parse(req.body);
    try {
      return await db.transaction(async (tx) => {
        if (body.isDefault) await tx.update(shifts).set({ isDefault: false }).where(eq(shifts.isDefault, true));
        const [row] = await tx.insert(shifts).values({ ...body, createdBy: req.auth.userId }).returning();
        await writeAudit(tx, req, { action: 'create', entity: 'shift', entityId: String(row.id), summary: `added the shift ${row.name} (${row.startsAt} to ${row.endsAt})`, before: null, after: body });
        return row;
      });
    } catch (e) {
      if (sameName(e)) throw new ConflictError('A shift with this name already exists');
      throw e;
    }
  });

  app.put('/shifts/:id', manage, async (req) => {
    const { id } = shiftId.parse(req.params);
    const body = shiftBody.parse(req.body);
    const [before] = await db.select().from(shifts).where(eq(shifts.id, id));
    if (!before) throw new NotFoundError('Shift not found');
    try {
      return await db.transaction(async (tx) => {
        if (body.isDefault) await tx.update(shifts).set({ isDefault: false }).where(and(eq(shifts.isDefault, true), ne(shifts.id, id)));
        const [row] = await tx.update(shifts).set(body).where(eq(shifts.id, id)).returning();
        await writeAudit(tx, req, {
          action: 'update',
          entity: 'shift',
          entityId: String(id),
          summary: `changed the shift ${row.name} (${row.startsAt} to ${row.endsAt})`,
          before: { name: before.name, startsAt: before.startsAt, endsAt: before.endsAt, isDefault: before.isDefault },
          after: body,
        });
        return row;
      });
    } catch (e) {
      if (sameName(e)) throw new ConflictError('A shift with this name already exists');
      throw e;
    }
  });

  app.delete('/shifts/:id', manage, async (req) => {
    const { id } = shiftId.parse(req.params);
    const [gone] = await db.delete(shifts).where(eq(shifts.id, id)).returning();
    if (!gone) throw new NotFoundError('Shift not found');
    await writeAudit(db, req, { action: 'delete', entity: 'shift', entityId: String(id), summary: `removed the shift ${gone.name}`, before: { name: gone.name, startsAt: gone.startsAt, endsAt: gone.endsAt }, after: null });
    return { ok: true };
  });

  // Give a shift to people from a day on: named people, a department, or everyone active.
  app.post('/shifts/:id/people', manage, async (req) => {
    const { id } = shiftId.parse(req.params);
    const body = z
      .object({
        from: z.string().refine(isISODate, 'Date is YYYY-MM-DD'),
        sipIds: z.array(z.string().min(1)).max(2000).optional(),
        departmentId: z.number().int().positive().optional(),
        everyone: z.boolean().optional(),
      })
      .refine((b) => !!b.sipIds?.length || !!b.departmentId || !!b.everyone, 'Choose who works this shift')
      .parse(req.body);
    const [shift] = await db.select().from(shifts).where(eq(shifts.id, id));
    if (!shift) throw new NotFoundError('Shift not found');
    const who = await db
      .select({ sipId: employees.sipId })
      .from(employees)
      .where(
        body.sipIds?.length
          ? inArray(employees.sipId, body.sipIds)
          : and(ne(employees.status, 'inactive'), body.departmentId ? eq(employees.departmentId, body.departmentId) : undefined),
      );
    if (body.sipIds?.length && who.length !== new Set(body.sipIds).size) throw new NotFoundError('Some of these employees were not found');
    if (!who.length) throw new ValidationError('Nobody matches');
    await db.transaction(async (tx) => {
      for (let i = 0; i < who.length; i += 500) {
        await tx
          .insert(employeeShifts)
          .values(who.slice(i, i + 500).map((p) => ({ sipId: p.sipId, shiftId: id, fromDay: body.from, createdBy: req.auth.userId })))
          .onConflictDoUpdate({ target: [employeeShifts.companyId, employeeShifts.sipId, employeeShifts.fromDay], set: { shiftId: id, createdBy: req.auth.userId } });
      }
      await writeAudit(tx, req, {
        action: 'update',
        entity: 'shift',
        entityId: String(id),
        summary: `gave the shift ${shift.name} to ${who.length} people from ${body.from}`,
        before: null,
        after: { from: body.from, people: who.length, departmentId: body.departmentId ?? null, everyone: !!body.everyone },
      });
    });
    return { ok: true, people: who.length };
  });
}
