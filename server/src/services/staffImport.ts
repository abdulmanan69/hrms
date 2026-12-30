/**
 * Adds many employees at once from a staff list (the columns of the company's
 * own sheet: SIP ID, name, department, role, joining date, CNIC, training
 * start, last working day, status, gender, petrol amount, salary amount).
 *
 * Two steps. planRows() reads the rows and says what is wrong with each one,
 * touching nothing. importStaff() then adds the rows that are fine: the
 * employee, their salary from the joining date, and their status (active, or
 * left on the last working day). With dryRun it only reports what it would do.
 */
import { db } from '../db/client.js';
import { departments, designations, employees, salaryStructures } from '../db/schema.js';
import { writeAudit } from '../lib/audit.js';
import { isISODate, todayISO } from '../lib/dates.js';
import { AppError } from '../lib/errors.js';
import { changeStatus, normalizeCnic } from './employeeRecords.js';
import { createEmployee } from './employees.js';
import { STANDARD_STRUCTURE } from './orgStructure.js';
import { fullName } from './people.js';
import { legacyColumns, splitGross, type StructureComponent } from './salaryComponents.js';
import { getSetting } from './settings.js';

type Actor = Parameters<typeof writeAudit>[1];

export interface StaffRow {
  sipId?: string | null;
  name?: string | null;
  department?: string | null;
  role?: string | null;
  dateOfJoining?: string | null;
  cnic?: string | null;
  trainingStart?: string | null;
  lastWorkingDay?: string | null;
  status?: string | null;
  gender?: string | null;
  petrolAmount?: string | number | null;
  salaryAmount?: string | number | null;
}

export type StaffStatus = 'active' | 'resigned' | 'terminated';

export interface PlannedRow {
  /** place in the file, counting the first person as 1 */
  line: number;
  /** null = HR generates one */
  sipId: string | null;
  name: string;
  firstName: string;
  lastName: string;
  department: string | null;
  role: string | null;
  dateOfJoining: string | null;
  cnic: string | null;
  trainingStart: string | null;
  lastWorkingDay: string | null;
  status: StaffStatus;
  gender: string | null;
  salary: number;
  petrol: number;
  /** reasons this row cannot be added */
  problems: string[];
  /** things HR should know; the row is still added */
  notes: string[];
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const blank = (v: unknown): boolean => v == null || /^[\s\-–—]*$/.test(String(v)) || /^(n\/?a|nil|none)$/i.test(String(v).trim());
const iso = (y: number, m: number, d: number): string | null => {
  const s = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return isISODate(s) ? s : null;
};

/** '2-Dec-26', '02 December 2026', '2026-12-02' or '02/12/2026' (day first) as YYYY-MM-DD; null when it is not a date. */
export function parseDay(v: string): string | null {
  const t = v.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (m) return iso(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[\s\-/.]([A-Za-z]{3,9})[\s\-/.,]+(\d{2}|\d{4})$/.exec(t);
  if (m) {
    const mon = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
    if (mon < 0) return null;
    return iso(m[3].length === 2 ? 2000 + +m[3] : +m[3], mon + 1, +m[1]);
  }
  m = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(t);
  if (m) return iso(+m[3], +m[2], +m[1]);
  return null;
}

/** '75,000', 'Rs. 75000' or 75000 as a whole number of rupees; null when it is not an amount. */
export function parseAmount(v: string | number | null | undefined): number | null {
  if (blank(v)) return 0;
  const t = String(v).replace(/rs\.?|pkr|,|\s/gi, '');
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  return Math.round(Number(t));
}

const SIP_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,29}$/;

/** Reads the rows and lists what is wrong with each. Looks only at the file, not at the database. */
export function planRows(rows: StaffRow[], today: string = todayISO()): PlannedRow[] {
  const sipSeen = new Map<string, number>();
  const cnicSeen = new Map<string, number>();
  return rows.map((r, i) => {
    const line = i + 1;
    const problems: string[] = [];
    const notes: string[] = [];

    const name = String(r.name ?? '').replace(/\s+/g, ' ').trim();
    const parts = name.split(' ');
    const firstName = parts[0] ?? '';
    const lastName = parts.slice(1).join(' ');
    if (!name) problems.push('The name is empty');
    else if (!lastName) problems.push('Give a first and a last name');
    else if (firstName.length > 60 || lastName.length > 60) problems.push('The name is too long');

    let sipId: string | null = null;
    if (blank(r.sipId)) notes.push('No SIP ID in the file: HR will give one');
    else {
      sipId = String(r.sipId).trim();
      if (!SIP_RE.test(sipId)) problems.push(`SIP ID ${sipId}: use letters, digits, dot, dash or underscore (up to 30)`);
      else {
        const first = sipSeen.get(sipId.toLowerCase());
        if (first) problems.push(`SIP ID ${sipId} is also on row ${first}`);
        else sipSeen.set(sipId.toLowerCase(), line);
      }
    }

    const day = (label: string, v: string | null | undefined): string | null => {
      if (blank(v)) return null;
      const d = parseDay(String(v));
      if (!d) problems.push(`${label} "${String(v).trim()}" is not a date. Use 2-Dec-26 or 2026-12-02`);
      return d;
    };
    const trainingStart = day('Training start date', r.trainingStart);
    let dateOfJoining = day('Date of joining', r.dateOfJoining);
    if (!dateOfJoining && blank(r.dateOfJoining)) {
      if (trainingStart) {
        dateOfJoining = trainingStart;
        notes.push('No joining date: the training start date is used');
      } else problems.push('There is no joining date');
    }
    if (dateOfJoining && dateOfJoining > today) notes.push('The joining date is in the future');
    const lastWorkingDay = day('Last working day', r.lastWorkingDay);

    let cnic: string | null = null;
    if (blank(r.cnic)) notes.push('No CNIC: add it on the profile');
    else {
      cnic = normalizeCnic(String(r.cnic));
      if (!cnic) problems.push('The CNIC must have 13 digits, like 12345-1234567-1');
      else {
        const first = cnicSeen.get(cnic);
        if (first) problems.push(`The same CNIC is on row ${first}`);
        else cnicSeen.set(cnic, line);
      }
    }

    const st = String(r.status ?? '').trim().toLowerCase();
    let status: StaffStatus = 'active';
    if (st === 'resigned' || st === 'terminated') status = st;
    else if (st !== 'active' && st !== '') problems.push(`Status "${String(r.status).trim()}" is not known. Use Active, Resigned or Terminated`);
    if (status === 'active' && lastWorkingDay) notes.push('Active with a last working day: the last working day is ignored');
    if (status !== 'active') {
      if (!lastWorkingDay) problems.push(`${status === 'resigned' ? 'Resigned' : 'Terminated'} needs a last working day`);
      else if (lastWorkingDay > today) problems.push('The last working day is after today');
      else if (dateOfJoining && lastWorkingDay < dateOfJoining) problems.push('The last working day is before the joining date');
    }

    const salary = parseAmount(r.salaryAmount);
    const petrol = parseAmount(r.petrolAmount);
    if (salary === null) problems.push(`Salary amount "${r.salaryAmount}" is not a number`);
    if (petrol === null) problems.push(`Petrol amount "${r.petrolAmount}" is not a number`);
    if (salary === 0) notes.push('No salary: set it on the Salary page');

    const g = String(r.gender ?? '').trim().toLowerCase();
    const gender = g === 'male' || g === 'm' ? 'Male' : g === 'female' || g === 'f' ? 'Female' : blank(r.gender) ? null : String(r.gender).trim().slice(0, 20);

    return {
      line,
      sipId,
      name,
      firstName,
      lastName,
      department: blank(r.department) ? null : String(r.department).replace(/\s+/g, ' ').trim().slice(0, 80),
      role: blank(r.role) ? null : String(r.role).replace(/\s+/g, ' ').trim().slice(0, 80),
      dateOfJoining,
      cnic,
      trainingStart,
      lastWorkingDay,
      status,
      gender,
      salary: salary ?? 0,
      petrol: petrol ?? 0,
      problems,
      notes,
    };
  });
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The department a name in the file stands for: its own name, or the standard department it is an older name of. */
export function departmentFor<T extends { name: string }>(name: string, existing: T[]): T | undefined {
  const direct = existing.find((d) => same(d.name, name));
  if (direct) return direct;
  const std = STANDARD_STRUCTURE.find((s) => same(s.name, name) || s.aliases.some((a) => same(a, name)));
  if (!std) return undefined;
  return existing.find((d) => same(d.name, std.name) || std.aliases.some((a) => same(a, d.name)));
}

export interface ImportedRow {
  line: number;
  name: string;
  sipId: string | null;
  department: string | null;
  role: string | null;
  status: StaffStatus;
  salary: number;
  petrol: number;
  /** added = in HR now (or would be, on a dry run); skipped = left out, see problems */
  result: 'added' | 'skipped';
  problems: string[];
  notes: string[];
}

export interface ImportOutcome {
  dryRun: boolean;
  rows: ImportedRow[];
  added: number;
  skipped: number;
  newDepartments: string[];
  newDesignations: string[];
}

/**
 * Adds the rows that have no problem. Each person is added on their own: one
 * that fails is reported and the rest go on. Run inside a company context.
 */
export async function importStaff(actor: Actor, rows: StaffRow[], opts: { dryRun: boolean }): Promise<ImportOutcome> {
  const planned = planRows(rows);
  const taken = await db.select({ sipId: employees.sipId, cnic: employees.cnic }).from(employees);
  const sipTaken = new Set(taken.map((t) => t.sipId.toLowerCase()));
  const cnicTaken = new Set(taken.map((t) => t.cnic).filter((c): c is string => !!c));
  for (const p of planned) {
    if (p.sipId && sipTaken.has(p.sipId.toLowerCase())) p.problems.push(`SIP ID ${p.sipId} is already in HR`);
    else if (p.cnic && cnicTaken.has(p.cnic)) p.problems.push('This CNIC is already on another employee');
  }

  const depts = await db.select().from(departments);
  const desigs = await db.select().from(designations);
  const newDepartments: string[] = [];
  const newDesignations: string[] = [];
  const sectionA = (await getSetting(db, 'salaryComponents')).sectionA;
  const out: ImportedRow[] = [];

  for (const p of planned) {
    const row: ImportedRow = {
      line: p.line,
      name: p.name,
      sipId: p.sipId,
      department: p.department,
      role: p.role,
      status: p.status,
      salary: p.salary,
      petrol: p.petrol,
      result: p.problems.length ? 'skipped' : 'added',
      problems: p.problems,
      notes: p.notes,
    };
    out.push(row);
    if (p.problems.length) continue;

    let dept = p.department ? departmentFor(p.department, depts) : undefined;
    let desig = p.role ? (desigs.find((d) => same(d.title, p.role!) && d.departmentId === (dept?.id ?? null)) ?? desigs.find((d) => same(d.title, p.role!))) : undefined;
    if (p.department && !dept && !newDepartments.some((n) => same(n, p.department!))) newDepartments.push(p.department);
    if (p.role && !desig && !newDesignations.some((n) => same(n, p.role!))) newDesignations.push(p.role);
    if (dept) row.department = dept.name;
    if (opts.dryRun) continue;

    try {
      await db.transaction(async (tx) => {
        if (p.department && !dept) {
          [dept] = await tx.insert(departments).values({ name: p.department }).returning();
          await writeAudit(tx, actor, { action: 'create', entity: 'department', entityId: dept.id, summary: `added the ${dept.name} department (staff list)`, after: dept });
        }
        if (p.role && !desig) {
          [desig] = await tx.insert(designations).values({ title: p.role, departmentId: dept?.id ?? null }).returning();
          await writeAudit(tx, actor, { action: 'create', entity: 'designation', entityId: desig.id, summary: `added the designation ${desig.title} (staff list)`, after: desig });
        }
        const emp = await createEmployee(
          tx,
          {
            sipId: p.sipId,
            firstName: p.firstName,
            lastName: p.lastName,
            cnic: p.cnic,
            gender: p.gender,
            departmentId: dept?.id ?? null,
            designationId: desig?.id ?? null,
            dateOfJoining: p.dateOfJoining!,
            remarks: p.trainingStart ? `Training started ${p.trainingStart}` : null,
          },
          'auth' in actor ? { userId: actor.auth?.userId ?? null, ip: actor.ip } : actor,
        );
        row.sipId = emp.sipId;

        if (p.salary > 0) {
          const comps: StructureComponent[] = splitGross(p.salary, sectionA).filter((c) => c.amount > 0 || c.key === 'basic');
          if (p.petrol > 0) {
            const at = comps.find((c) => c.key === 'petrol');
            if (at) at.amount += p.petrol;
            else comps.push({ key: 'petrol', name: 'Petrol', amount: p.petrol });
          }
          const gross = comps.reduce((n, c) => n + c.amount, 0);
          const [created] = await tx
            .insert(salaryStructures)
            .values({
              sipId: emp.sipId,
              effectiveFrom: emp.dateOfJoining,
              ...legacyColumns(comps),
              grossSalary: gross,
              components: comps,
              note: 'From the staff list',
              createdBy: 'auth' in actor ? (actor.auth?.userId ?? null) : actor.userId,
            })
            .returning();
          await writeAudit(tx, actor, {
            action: 'create',
            entity: 'salary_structure',
            entityId: created.id,
            summary: `set ${fullName(emp)}'s gross salary to PKR ${gross.toLocaleString('en-PK')} from ${emp.dateOfJoining} (staff list)`,
            after: created,
          });
        }

        if (p.status === 'active') {
          if (emp.dateOfJoining <= todayISO()) await changeStatus(tx, actor, emp.sipId, 'activate', 'Added from the staff list', true);
          else row.notes.push('Left as pending until the joining date');
        } else {
          await changeStatus(tx, actor, emp.sipId, 'deactivate', p.status === 'resigned' ? 'Resigned' : 'Terminated', false, p.lastWorkingDay);
        }
      });
      if (dept && !depts.includes(dept)) depts.push(dept);
      if (desig && !desigs.includes(desig)) desigs.push(desig);
    } catch (err) {
      // only this person is undone; the rest of the file goes on
      row.result = 'skipped';
      row.problems = [err instanceof AppError ? err.message : 'Could not add this person'];
      if (!(err instanceof AppError)) console.error('staff import row failed:', err);
    }
  }

  // one audit row for the whole file, so the trail shows who brought the list in
  const added = out.filter((r) => r.result === 'added').length;
  if (!opts.dryRun && added > 0) {
    await writeAudit(db, actor, {
      action: 'import',
      entity: 'employee',
      entityId: 'staff-list',
      summary: `added ${added} ${added === 1 ? 'employee' : 'employees'} from a staff list${out.length - added ? `, ${out.length - added} left out` : ''}`,
      after: { rows: out.length, added, skipped: out.length - added },
    });
  }
  return { dryRun: opts.dryRun, rows: out, added, skipped: out.length - added, newDepartments, newDesignations };
}

