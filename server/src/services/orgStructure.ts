/**
 * The company's standard organisation: departments, the designations inside
 * each one, and who each designation normally reports to.
 *
 * This is structure only. What a person may do in the app comes from their
 * role, never from their designation; and each employee's own manager is set
 * on their record, whatever the designation chain says.
 */
import { count, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { applications, applyLinks, departments, designations, employees } from '../db/schema.js';

export interface StandardDesignation {
  title: string;
  team?: string;
  /** title of the designation it reports to, in the same department */
  reportsTo?: string;
}
export interface StandardDepartment {
  name: string;
  /** older names of the same department: a match is renamed, not duplicated */
  aliases: string[];
  designations: StandardDesignation[];
}

/** Manager, assistant manager, supervisor, executive, intern: the ladder most departments share. */
function ladder(prefix: string): StandardDesignation[] {
  return [
    { title: `${prefix} Manager` },
    { title: `Assistant ${prefix} Manager`, reportsTo: `${prefix} Manager` },
    { title: `${prefix} Supervisor`, reportsTo: `Assistant ${prefix} Manager` },
    { title: `${prefix} Executive`, reportsTo: `${prefix} Supervisor` },
    { title: `${prefix} Intern`, reportsTo: `${prefix} Executive` },
  ];
}

export const STANDARD_STRUCTURE: StandardDepartment[] = [
  {
    name: 'Operations',
    aliases: [],
    designations: [
      { title: 'Project Manager', team: 'Management' },
      { title: 'Operations Manager', team: 'Management', reportsTo: 'Project Manager' },
      { title: 'Fronter Floor Manager', team: 'Fronter Team', reportsTo: 'Operations Manager' },
      { title: 'Fronter Team Lead', team: 'Fronter Team', reportsTo: 'Fronter Floor Manager' },
      { title: 'Fronter', team: 'Fronter Team', reportsTo: 'Fronter Team Lead' },
      { title: 'Closer Manager', team: 'Closer Team', reportsTo: 'Operations Manager' },
      { title: 'Closer Team Lead', team: 'Closer Team', reportsTo: 'Closer Manager' },
      { title: 'Closer', team: 'Closer Team', reportsTo: 'Closer Team Lead' },
    ],
  },
  { name: 'Quality Assurance', aliases: ['Quality', 'QA'], designations: ladder('Quality') },
  { name: 'IT', aliases: ['Information Technology'], designations: ladder('IT') },
  {
    name: 'Administration',
    aliases: ['Admin'],
    designations: [
      ...ladder('Admin').slice(0, 4),
      { title: 'Office Assistant', reportsTo: 'Admin Supervisor' },
      { title: 'Security Officer', reportsTo: 'Admin Supervisor' },
      { title: 'Janitorial Staff', reportsTo: 'Admin Supervisor' },
    ],
  },
  { name: 'Accounts & Finance', aliases: ['Finance', 'Accounts', 'Accounts and Finance'], designations: ladder('Accounts') },
  { name: 'MIS', aliases: ['Management Information Systems'], designations: ladder('MIS') },
  { name: 'Human Resources', aliases: ['HR'], designations: ladder('HR') },
];

/**
 * The starter designations every company was created with before the standard
 * structure, and the standard designation that takes over from each.
 */
export const LEGACY_DESIGNATIONS: Record<string, string> = {
  'Sales Associate': 'Fronter',
  'Senior Sales Associate': 'Closer',
  'Team Lead, Sales': 'Fronter Team Lead',
  'Operations Executive': 'Fronter',
  'QA Analyst': 'Quality Executive',
  'QA Lead': 'Quality Supervisor',
  'HR Officer': 'HR Executive',
  Recruiter: 'HR Executive',
  Accountant: 'Accounts Executive',
  'Payroll Officer': 'Accounts Executive',
  'Finance Manager': 'Accounts Manager',
  'IT Support Engineer': 'IT Executive',
  'Software Engineer': 'IT Executive',
};
/** The starter department with no place in the standard structure, and where its people go. */
const LEGACY_DEPARTMENT = { name: 'Sales', movesTo: 'Operations' };

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The existing department a standard one stands for: its own name first, then an older name. */
export function matchDepartment<T extends { name: string }>(std: StandardDepartment, existing: T[]): T | undefined {
  return existing.find((d) => same(d.name, std.name)) ?? existing.find((d) => std.aliases.some((a) => same(a, d.name)));
}

/**
 * True when making `id` report to `reportsToId` would close a loop.
 * `parentOf` maps each designation to the one it reports to now.
 */
export function wouldLoop(id: number, reportsToId: number, parentOf: Map<number, number | null>): boolean {
  let at: number | null | undefined = reportsToId;
  for (let hops = 0; at != null && hops <= parentOf.size + 1; hops++) {
    if (at === id) return true;
    at = parentOf.get(at);
  }
  return false;
}

export interface StructureResult {
  departmentsAdded: number;
  departmentsRenamed: number;
  designationsAdded: number;
  designationsUpdated: number;
  /** starter designations taken away, their people moved to the standard one */
  designationsRemoved: number;
  departmentsRemoved: number;
  employeesMoved: number;
}

/**
 * Bring the current company up to the standard structure: add and arrange the
 * standard departments and designations, then take away the old starter ones,
 * moving their people to the standard designation that replaces each.
 * Designations and departments the company made itself are left alone, and a
 * job description already written is kept. Safe to run again.
 * Call inside a company context.
 */
export async function applyStandardStructure(): Promise<StructureResult> {
  const result: StructureResult = {
    departmentsAdded: 0,
    departmentsRenamed: 0,
    designationsAdded: 0,
    designationsUpdated: 0,
    designationsRemoved: 0,
    departmentsRemoved: 0,
    employeesMoved: 0,
  };
  const depts = await db.select().from(departments);
  const desigs = await db.select().from(designations);

  for (const [i, std] of STANDARD_STRUCTURE.entries()) {
    let dept = matchDepartment(std, depts);
    if (!dept) {
      [dept] = await db.insert(departments).values({ name: std.name, sortOrder: i + 1 }).returning();
      depts.push(dept);
      result.departmentsAdded++;
    } else {
      if (dept.name !== std.name) result.departmentsRenamed++;
      [dept] = await db.update(departments).set({ name: std.name, sortOrder: i + 1 }).where(eq(departments.id, dept.id)).returning();
    }

    const idByTitle = new Map<string, number>();
    for (const [j, d] of std.designations.entries()) {
      const found =
        desigs.find((x) => x.departmentId === dept.id && same(x.title, d.title)) ??
        desigs.find((x) => x.departmentId == null && same(x.title, d.title));
      if (found) {
        await db
          .update(designations)
          .set({ title: d.title, departmentId: dept.id, team: d.team ?? null, sortOrder: j + 1 })
          .where(eq(designations.id, found.id));
        idByTitle.set(d.title, found.id);
        result.designationsUpdated++;
      } else {
        const [row] = await db
          .insert(designations)
          .values({ title: d.title, departmentId: dept.id, team: d.team ?? null, sortOrder: j + 1 })
          .returning();
        idByTitle.set(d.title, row.id);
        result.designationsAdded++;
      }
    }
    for (const d of std.designations) {
      await db
        .update(designations)
        .set({ reportsToId: d.reportsTo ? idByTitle.get(d.reportsTo) ?? null : null })
        .where(eq(designations.id, idByTitle.get(d.title)!));
    }
  }
  await removeStarters(result);
  return result;
}

async function removeStarters(result: StructureResult): Promise<void> {
  const desigs = await db.select().from(designations);
  for (const old of desigs) {
    const takesOver = Object.entries(LEGACY_DESIGNATIONS).find(([title]) => same(title, old.title))?.[1];
    if (!takesOver) continue;
    const next = desigs.find((d) => d.title === takesOver && d.departmentId != null);
    if (!next) continue;
    const moved = await db
      .update(employees)
      .set({ designationId: next.id, departmentId: next.departmentId })
      .where(eq(employees.designationId, old.id))
      .returning({ sipId: employees.sipId });
    result.employeesMoved += moved.length;
    await db.update(designations).set({ reportsToId: next.id }).where(eq(designations.reportsToId, old.id));
    await db.delete(designations).where(eq(designations.id, old.id));
    result.designationsRemoved++;
  }

  const depts = await db.select().from(departments);
  const old = depts.find((d) => same(d.name, LEGACY_DEPARTMENT.name));
  const next = depts.find((d) => d.name === LEGACY_DEPARTMENT.movesTo);
  if (!old || !next) return;
  // a department with designations of the company's own is still theirs: keep it
  const [{ n }] = await db.select({ n: count() }).from(designations).where(eq(designations.departmentId, old.id));
  if (n > 0) return;
  const moved = await db.update(employees).set({ departmentId: next.id }).where(eq(employees.departmentId, old.id)).returning({ sipId: employees.sipId });
  result.employeesMoved += moved.length;
  await db.update(applications).set({ departmentId: next.id }).where(eq(applications.departmentId, old.id));
  await db.update(applyLinks).set({ departmentId: next.id }).where(eq(applyLinks.departmentId, old.id));
  await db.delete(departments).where(eq(departments.id, old.id));
  result.departmentsRemoved++;
}
