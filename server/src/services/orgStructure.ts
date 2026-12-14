/**
 * The company's standard organisation: departments, the designations inside
 * each one, and who each designation normally reports to.
 *
 * This is structure only. What a person may do in the app comes from their
 * role, never from their designation; and each employee's own manager is set
 * on their record, whatever the designation chain says.
 */
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { departments, designations } from '../db/schema.js';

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
}

/**
 * Bring the current company up to the standard structure. Only adds and
 * arranges: nothing is deleted or retired, no employee is moved, and a job
 * description already written is kept. Safe to run again.
 * Call inside a company context.
 */
export async function applyStandardStructure(): Promise<StructureResult> {
  const result: StructureResult = { departmentsAdded: 0, departmentsRenamed: 0, designationsAdded: 0, designationsUpdated: 0 };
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
  return result;
}
