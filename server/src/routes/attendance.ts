/**
 * Attendance. Mounted at /api/v1/attendance.
 *
 *   GET    /attendance?month=&department=&q=      month grid: everyone, every shift day
 *   GET    /attendance/day?day=&department=&q=    one shift day: everyone, to mark the day
 *   GET    /attendance/people/:sipId?month=        one person's month (profile, self-service)
 *   PUT    /attendance/people/:sipId/:day          set a day by hand { status, arrival, departure, excused, kind, note }
 *   DELETE /attendance/people/:sipId/:day          hand the day back to the dialer
 *   PUT    /attendance/days                         set many days by hand in one go (a month's sheet)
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
import { attendanceDays, departments, employeeShifts, employees, leaveApplications, shifts } from '../db/schema.js';
import { assertCanReadEmployee, can, requirePermission } from '../auth/plugin.js';
import type { AuthContext } from '../auth/session.js';
import { writeAudit } from '../lib/audit.js';
import { addDays, isISODate, isMonth, monthBounds, todayISO } from '../lib/dates.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../lib/errors.js';
import { employeeNameSql } from '../services/people.js';
import { getSetting, setSetting } from '../services/settings.js';
import {
  KIND_LABEL,
  MANUAL_STATUSES,
  STATUS_LABEL,
  clockInstant,
  departureInstant,
  isOffDay,
  judgeDay,
  kindFor,
  mergeFacts,
  shiftDayOf,
  shiftWindow,
  type AttendanceSettings,
  type AttendanceStatus,
  type DayFacts,
  type DayKind,
  type ManualStatus,
} from '../services/attendance.js';

const month = z.string().refine(isMonth, 'Month is YYYY-MM');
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
}

export interface DayShift {
  id: number | null;
  name: string | null;
  start: string;
  end: string | null;
}

/** What HR may set on a day. A time is HH:MM local; null clears it. */
const dayBody = z.object({
  status: z.enum(MANUAL_STATUSES).nullable().optional(),
  arrival: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Times are HH:MM').nullable().optional(),
  departure: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Times are HH:MM').nullable().optional(),
  excused: z.boolean().optional(),
  kind: z.string().max(20).nullable().optional(),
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
    return s.shiftStart ? { id: null, name: null, start: s.shiftStart, end: null } : null;
  };
}

const windowOf = (day: string, shift: DayShift | null, s: AttendanceSettings) => shiftWindow(day, shift && shift.id !== null ? shift : null, s);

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
    note: d.note ?? null,
  };
}

interface Person {
  sipId: string;
  name: string;
  department: string | null;
  dateOfJoining: string;
}

/** Every day of the range for these people, judged. */
export async function buildDays(tx: DbOrTx, people: Person[], from: string, to: string): Promise<Map<string, PersonDay[]>> {
  const out = new Map<string, PersonDay[]>();
  if (!people.length) return out;
  const sips = people.map((p) => p.sipId);
  const s = (await getSetting(tx, 'attendance')) as AttendanceSettings;
  const leaveRules = await getSetting(tx, 'leave');
  const today = shiftDayOf(new Date(), s);
  const lookback = addDays(from, -30);
  const shiftOf = await shiftFinder(tx, sips, to, s);

  const rows = await tx
    .select()
    .from(attendanceDays)
    .where(and(inArray(attendanceDays.sipId, sips), gte(attendanceDays.day, lookback), lte(attendanceDays.day, to)));
  const leave = await tx
    .select({ sipId: leaveApplications.sipId, startDate: leaveApplications.startDate, endDate: leaveApplications.endDate })
    .from(leaveApplications)
    .where(and(inArray(leaveApplications.sipId, sips), eq(leaveApplications.status, 'approved'), lte(leaveApplications.startDate, to), gte(leaveApplications.endDate, from)));

  const facts = new Map<string, DayFacts[]>();
  const manual = new Map<string, { status: ManualStatus | null; note: string | null; arrivalAt: Date | null; departureAt: Date | null; excused: boolean; kind: string | null }>();
  const dialed = new Map<string, string[]>(); // sip → days with calls, for "expected"
  for (const r of rows) {
    const k = `${r.sipId} ${r.day}`;
    if (r.source === 'manual') {
      manual.set(k, { status: r.status as ManualStatus | null, note: r.note, arrivalAt: r.arrivalAt, departureAt: r.departureAt, excused: r.excused, kind: r.kind });
      continue;
    }
    if (r.calls > 0) dialed.set(r.sipId, [...(dialed.get(r.sipId) ?? []), r.day]);
    if (r.day < from) continue;
    facts.set(k, [...(facts.get(k) ?? []), { firstAt: r.firstAt, lastAt: r.lastAt, calls: r.calls, talkSec: r.talkSec }]);
  }
  const onLeave = (sip: string, day: string) => leave.some((l) => l.sipId === sip && l.startDate <= day && l.endDate >= day);

  for (const p of people) {
    const days: PersonDay[] = [];
    const myDialed = dialed.get(p.sipId) ?? [];
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const k = `${p.sipId} ${d}`;
      const f = mergeFacts(facts.get(k) ?? []);
      const m = manual.get(k) ?? null;
      const before = d >= p.dateOfJoining;
      const expected =
        before &&
        (s.absentFor === 'everyone' || (s.absentFor === 'dialer_agents' && myDialed.some((x) => x < d && x >= addDays(d, -30))));
      const shift = shiftOf(p.sipId, d);
      const r = judgeDay({ day: d, today, facts: f, manual: m, onLeave: onLeave(p.sipId, d), offDay: isOffDay(d, leaveRules), expected, shift: windowOf(d, shift, s) }, s);
      days.push({
        day: d,
        status: r.status,
        manual: r.manual,
        chosen: m?.status ?? null,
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
        kind: kindFor(r.status, m?.kind),
        shift,
      });
    }
    out.set(p.sipId, days);
  }
  return out;
}

export function totalsOf(days: PersonDay[]) {
  const t = { present: 0, late: 0, early_left: 0, half_day: 0, absent: 0, leave: 0, off: 0, working: 0, excused: 0, calls: 0, talkSec: 0 };
  for (const d of days) {
    if (d.status) t[d.status]++;
    if (d.excused) t.excused++;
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
    const q = z
      .object({ month: month.default(todayISO().slice(0, 7)), department: z.coerce.number().int().positive().optional(), q: z.string().trim().max(100).optional() })
      .parse(req.query);
    const { start, end } = monthBounds(q.month);
    const where = and(
      scope(req.auth),
      ne(employees.status, 'inactive'),
      lte(employees.dateOfJoining, end),
      q.department ? eq(employees.departmentId, q.department) : undefined,
      q.q ? or(ilike(employeeNameSql, `%${q.q}%`), ilike(employees.sipId, `%${q.q}%`)) : undefined,
    );
    const people = await db
      .select({ sipId: employees.sipId, name: employeeNameSql, department: departments.name, dateOfJoining: employees.dateOfJoining })
      .from(employees)
      .leftJoin(departments, eq(employees.departmentId, departments.id))
      .where(where)
      .orderBy(employeeNameSql);
    const days = await buildDays(db, people, start, end);
    const settings = await getSetting(db, 'attendance');
    const [{ lastSync }] = await db.select({ lastSync: sql<string | null>`max(${attendanceDays.updatedAt})` }).from(attendanceDays).where(ne(attendanceDays.source, 'manual'));
    return {
      month: q.month,
      settings,
      today: shiftDayOf(new Date(), settings as AttendanceSettings),
      lastSync,
      labels: STATUS_LABEL,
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
    const q = z
      .object({ day: z.string().refine(isISODate, 'Date is YYYY-MM-DD').default(today), department: z.coerce.number().int().positive().optional(), q: z.string().trim().max(100).optional() })
      .parse(req.query);
    const people = await db
      .select({ sipId: employees.sipId, name: employeeNameSql, department: departments.name, dateOfJoining: employees.dateOfJoining })
      .from(employees)
      .leftJoin(departments, eq(employees.departmentId, departments.id))
      .where(
        and(
          scope(req.auth),
          ne(employees.status, 'inactive'),
          lte(employees.dateOfJoining, q.day),
          q.department ? eq(employees.departmentId, q.department) : undefined,
          q.q ? or(ilike(employeeNameSql, `%${q.q}%`), ilike(employees.sipId, `%${q.q}%`)) : undefined,
        ),
      )
      .orderBy(employeeNameSql);
    const days = await buildDays(db, people, q.day, q.day);
    return { day: q.day, today, settings, data: people.map((p) => ({ ...p, day: days.get(p.sipId)![0] })) };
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
    await db
      .insert(attendanceDays)
      .values({ sipId, day, source: 'manual', ...v, createdBy: req.auth.userId })
      .onConflictDoUpdate({
        target: [attendanceDays.companyId, attendanceDays.sipId, attendanceDays.day, attendanceDays.source, attendanceDays.context],
        set: { ...v, createdBy: req.auth.userId, updatedAt: new Date() },
      });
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
    const gone = await db
      .delete(attendanceDays)
      .where(and(eq(attendanceDays.sipId, sipId), eq(attendanceDays.day, day), eq(attendanceDays.source, 'manual')))
      .returning();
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
    const rows: { sipId: string; day: string; source: string; createdBy: number | null; status: ManualStatus | null; arrivalAt: Date | null; departureAt: Date | null; excused: boolean; kind: DayKind | null; note: string | null }[] = [];
    const cleared: { sipId: string; day: string }[] = [];
    for (const d of asked) {
      const v = manualValues(d, d.day, shiftOf(d.sipId, d.day), s);
      if (v) rows.push({ sipId: d.sipId, day: d.day, source: 'manual', createdBy: req.auth.userId, ...v });
      else cleared.push({ sipId: d.sipId, day: d.day });
    }
    await db.transaction(async (tx) => {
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
              createdBy: req.auth.userId,
              updatedAt: new Date(),
            },
          });
      }
      for (const c of cleared) {
        await tx.delete(attendanceDays).where(and(eq(attendanceDays.sipId, c.sipId), eq(attendanceDays.day, c.day), eq(attendanceDays.source, 'manual')));
      }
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
        after: { days: rows.length, cleared: cleared.length, people: sips.length, from: days[0], to: days[days.length - 1] },
      });
    });
    return { ok: true, days: rows.length, cleared: cleared.length, people: sips.length };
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
