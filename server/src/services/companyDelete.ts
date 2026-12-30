/**
 * Deletes one company and everything in it: people, payroll, leave,
 * recruitment, files, settings, sign-ins, API keys and webhooks. One
 * transaction: either the whole company goes or nothing changes.
 *
 * Refused for the company the caller's own sign-in lives in, and for any
 * company that holds a super admin, so the platform always keeps someone who
 * can sign in. Cannot be undone.
 */
import { and, eq, ne, sql } from 'drizzle-orm';
import { rootDb } from '../db/client.js';
import { companies, employees, sessions, users } from '../db/schema.js';
import { ConflictError, NotFoundError, ValidationError } from '../lib/errors.js';
import { invalidateAuthCache } from '../auth/session.js';

/**
 * Every company table, in an order that respects their links: a table comes
 * before the tables it points to. A new company table must be added here;
 * the delete fails (and changes nothing) while one is missing.
 */
export const COMPANY_TABLES = [
  'webhook_deliveries',
  'webhooks',
  'events',
  'api_keys',
  'notifications',
  'audit_trail',
  'sessions',
  'attendance_days',
  'employee_shifts',
  'shifts',
  'perk_awards',
  'sales',
  'employee_metrics',
  'employee_links',
  'leave_applications',
  'leave_ledger',
  'leave_types',
  'loans_advances',
  'payslip_lines',
  'payslips',
  'payroll_runs',
  'salary_structures',
  'employee_documents',
  'interviews',
  'stage_history',
  'applications',
  'communications',
  'candidate_documents',
  'apply_links',
  'employees',
  'candidates',
  'designations',
  'departments',
  'settings',
  'stored_files',
  'sip_counters',
  'users',
  'roles',
] as const;

export interface CompanyDeleted {
  id: number;
  name: string;
  slug: string;
  /** rows removed per table (tables with none are left out) */
  removed: Record<string, number>;
}

export async function deleteCompany(id: number, confirmSlug: string, actor: { homeCompanyId: number }): Promise<CompanyDeleted> {
  const [company] = await rootDb.select().from(companies).where(eq(companies.id, id));
  if (!company) throw new NotFoundError('Company not found');
  if (confirmSlug !== company.slug) throw new ValidationError(`To delete ${company.name}, send its code: ${company.slug}`);
  if (id === actor.homeCompanyId) throw new ConflictError('You cannot delete the company your own sign-in belongs to');
  const [admin] = await rootDb.select({ id: users.id }).from(users).where(and(eq(users.companyId, id), eq(users.isSuperAdmin, true))).limit(1);
  if (admin) throw new ConflictError('This company holds a super admin sign-in. Move or remove that sign-in first');

  const removed: Record<string, number> = {};
  await rootDb.transaction(async (tx) => {
    // The default company_id of every table reads this setting.
    await tx.execute(sql`select set_config('app.company_id', ${String(id)}, true)`);
    // A super admin working in this company keeps their session: it goes home.
    await tx.execute(sql`
      update sessions s set company_id = u.company_id
      from users u
      where s.user_id = u.id and s.company_id = ${id} and u.company_id <> ${id}`);
    // Sign-ins point at staff records and staff records at sign-ins: cut one side.
    await tx.update(users).set({ sipId: null }).where(eq(users.companyId, id));
    for (const table of COMPANY_TABLES) {
      const r = await tx.execute(sql`delete from ${sql.identifier(table)} where company_id = ${id}`);
      const n = (r as unknown as { rowCount?: number | null }).rowCount ?? 0;
      if (n) removed[table] = n;
    }
    await tx.delete(companies).where(eq(companies.id, id));
  });
  invalidateAuthCache();
  return { id, name: company.name, slug: company.slug, removed };
}

/** What deleting the company would take away. Changes nothing. */
export async function companyDeleteCounts(id: number): Promise<{ name: string; slug: string; employees: number; users: number; superAdmins: number; sessionsFromOutside: number }> {
  const [company] = await rootDb.select().from(companies).where(eq(companies.id, id));
  if (!company) throw new NotFoundError('Company not found');
  const [e] = await rootDb.select({ n: sql<number>`count(*)::int` }).from(employees).where(eq(employees.companyId, id));
  const [u] = await rootDb
    .select({ n: sql<number>`count(*)::int`, admins: sql<number>`count(*) filter (where ${users.isSuperAdmin})::int` })
    .from(users)
    .where(eq(users.companyId, id));
  const [s] = await rootDb
    .select({ n: sql<number>`count(*)::int` })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.companyId, id), ne(users.companyId, id)));
  return { name: company.name, slug: company.slug, employees: e.n, users: u.n, superAdmins: u.admins, sessionsFromOutside: s.n };
}
