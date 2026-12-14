/** Departments and designations: the small lookup lists every module reads. */
import type { FastifyInstance } from 'fastify';
import { and, asc, count, eq, ilike, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { db } from '../db/client.js';
import { applications, applyLinks, departments, designations, employees } from '../db/schema.js';
import { can, requirePermission } from '../auth/plugin.js';
import type { Permission } from '../auth/permissions.js';
import { employeeNameSql } from '../services/people.js';
import { AppError, ConflictError, NotFoundError } from '../lib/errors.js';
import { applyStandardStructure, wouldLoop } from '../services/orgStructure.js';
import { writeAudit } from '../lib/audit.js';

export async function orgRoutes(app: FastifyInstance): Promise<void> {
  // Lookups are readable by any signed-in user (forms need them).
  app.get('/departments', async () => {
    const rows = await db
      .select({
        id: departments.id,
        name: departments.name,
        sortOrder: departments.sortOrder,
        active: departments.active,
        headcount: sql<number>`(select count(*)::int from ${employees} where ${employees.departmentId} = ${departments.id} and ${employees.status} = 'active')`,
      })
      .from(departments)
      // arranged ones first in their order, the rest by name
      .orderBy(sql`${departments.sortOrder} = 0`, asc(departments.sortOrder), asc(departments.name));
    return { data: rows };
  });

  app.get('/designations', async () => {
    const boss = alias(designations, 'boss');
    const rows = await db
      .select({
        id: designations.id,
        title: designations.title,
        departmentId: designations.departmentId,
        departmentName: departments.name,
        team: designations.team,
        sortOrder: designations.sortOrder,
        reportsToId: designations.reportsToId,
        reportsToTitle: boss.title,
        jobDescription: designations.jobDescription,
        active: designations.active,
        headcount: sql<number>`(select count(*)::int from ${employees} where ${employees.designationId} = ${designations.id} and ${employees.status} = 'active')`,
      })
      .from(designations)
      .leftJoin(departments, eq(designations.departmentId, departments.id))
      .leftJoin(boss, eq(designations.reportsToId, boss.id))
      // senior first inside each department; ones never arranged go last, by title
      .orderBy(
        sql`${departments.sortOrder} is null or ${departments.sortOrder} = 0`,
        asc(departments.sortOrder),
        asc(departments.name),
        sql`${designations.sortOrder} = 0`,
        asc(designations.sortOrder),
        asc(designations.title),
      );
    return { data: rows };
  });

  /**
   * Light employee lookup for pickers (payroll, leave, users, manager field).
   * Managers with only team.view see their direct reports.
   */
  app.get(
    '/people',
    {
      preHandler: requirePermission(
        'employees.view',
        'team.view',
        'payroll.view',
        'leave.view',
        'leave.approve',
        'leave.manage',
        'users.manage',
        'recruitment.manage',
      ),
    },
    async (req) => {
      const q = z
        .object({
          search: z.string().trim().optional(),
          status: z.enum(['active', 'pending', 'inactive', 'all']).default('active'),
          limit: z.coerce.number().int().min(1).max(500).default(50),
        })
        .parse(req.query);
      const broad = ['employees.view', 'payroll.view', 'leave.view', 'leave.approve', 'leave.manage', 'users.manage', 'recruitment.manage'].some(
        (p) => can(req.auth, p as Permission),
      );
      const term = q.search ? `%${q.search}%` : null;
      const rows = await db
        .select({
          sipId: employees.sipId,
          name: employeeNameSql,
          status: employees.status,
          departmentName: departments.name,
          designationTitle: designations.title,
        })
        .from(employees)
        .leftJoin(departments, eq(employees.departmentId, departments.id))
        .leftJoin(designations, eq(employees.designationId, designations.id))
        .where(
          and(
            q.status === 'all' ? undefined : eq(employees.status, q.status),
            broad ? undefined : eq(employees.managerSipId, req.auth.sipId ?? '__none__'),
            term
              ? or(
                  ilike(employees.sipId, term),
                  ilike(employeeNameSql, term),
                  // matching on CNIC would reveal whose CNIC it is: only for those allowed to see CNICs
                  can(req.auth, 'employees.sensitive') ? ilike(employees.cnic, term) : undefined,
                )
              : undefined,
          ),
        )
        .orderBy(asc(employees.firstName), asc(employees.lastName))
        .limit(q.limit);
      return { data: rows };
    },
  );

  const manage = { preHandler: requirePermission('employees.manage') };

  app.post('/departments', manage, async (req, reply) => {
    const body = z.object({ name: z.string().trim().min(1).max(80), sortOrder: z.number().int().min(0).max(999).optional() }).parse(req.body);
    const [row] = await db.insert(departments).values(body).returning();
    await writeAudit(db, req, { action: 'create', entity: 'department', entityId: row.id, summary: `added the ${row.name} department`, after: row });
    return reply.status(201).send(row);
  });

  app.patch('/departments/:id', manage, async (req) => {
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    const body = z
      .object({ name: z.string().trim().min(1).max(80).optional(), sortOrder: z.number().int().min(0).max(999).optional(), active: z.boolean().optional() })
      .parse(req.body);
    const [before] = await db.select().from(departments).where(eq(departments.id, id));
    if (!before) throw new NotFoundError('Department not found');
    const [after] = await db.update(departments).set(body).where(eq(departments.id, id)).returning();
    await writeAudit(db, req, { action: 'update', entity: 'department', entityId: id, summary: `updated the ${after.name} department`, before, after });
    return after;
  });

  const designationFields = {
    departmentId: z.number().int().nullable().optional(),
    team: z.string().trim().max(60).nullable().optional(),
    sortOrder: z.number().int().min(0).max(999).optional(),
    reportsToId: z.number().int().nullable().optional(),
    jobDescription: z.string().trim().max(20000).nullable().optional(),
  };

  /** The designation chain must stay a tree: no one reports to themselves, directly or through others. */
  async function checkReportsTo(id: number | null, reportsToId: number | null | undefined): Promise<void> {
    if (reportsToId == null) return;
    const all = await db.select({ id: designations.id, reportsToId: designations.reportsToId }).from(designations);
    if (!all.some((d) => d.id === reportsToId)) throw new AppError(422, 'Pick a designation from the list to report to', 'validation');
    if (id != null && wouldLoop(id, reportsToId, new Map(all.map((d) => [d.id, d.reportsToId])))) {
      throw new AppError(422, 'That would make this designation report to itself. Pick one above it', 'validation');
    }
  }

  app.post('/designations', manage, async (req, reply) => {
    const body = z.object({ title: z.string().trim().min(1).max(80), ...designationFields }).parse(req.body);
    await checkReportsTo(null, body.reportsToId);
    const [row] = await db
      .insert(designations)
      .values({ ...body, departmentId: body.departmentId ?? null, team: body.team || null, jobDescription: body.jobDescription || null })
      .returning();
    await writeAudit(db, req, { action: 'create', entity: 'designation', entityId: row.id, summary: `added the designation ${row.title}`, after: row });
    return reply.status(201).send(row);
  });

  app.patch('/designations/:id', manage, async (req) => {
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    const body = z
      .object({ title: z.string().trim().min(1).max(80).optional(), ...designationFields, active: z.boolean().optional() })
      .parse(req.body);
    const [before] = await db.select().from(designations).where(eq(designations.id, id));
    if (!before) throw new NotFoundError('Designation not found');
    await checkReportsTo(id, body.reportsToId);
    const set = { ...body };
    if (set.team !== undefined) set.team = set.team || null;
    if (set.jobDescription !== undefined) set.jobDescription = set.jobDescription || null;
    const [after] = await db.update(designations).set(set).where(eq(designations.id, id)).returning();
    await writeAudit(db, req, { action: 'update', entity: 'designation', entityId: id, summary: `updated the designation ${after.title}`, before, after });
    return after;
  });

  /**
   * Deleting is for entries made by mistake: it is refused while any record
   * still points at the entry, so nothing loses its department or designation.
   * An entry that was really used is retired instead.
   */
  app.delete('/designations/:id', manage, async (req, reply) => {
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    const [before] = await db.select().from(designations).where(eq(designations.id, id));
    if (!before) throw new NotFoundError('Designation not found');
    const [{ n }] = await db.select({ n: count() }).from(employees).where(eq(employees.designationId, id));
    if (n > 0) {
      throw new ConflictError(
        `${n} employee record${n === 1 ? '' : 's'}, former staff included, still ${n === 1 ? 'has' : 'have'} this designation. Move them to another designation first, or keep it retired`,
      );
    }
    // designations that reported to this one move up to whatever it reported to
    await db.update(designations).set({ reportsToId: before.reportsToId }).where(eq(designations.reportsToId, id));
    await db.delete(designations).where(eq(designations.id, id));
    await writeAudit(db, req, { action: 'delete', entity: 'designation', entityId: id, summary: `deleted the designation ${before.title}`, before });
    return reply.status(204).send();
  });

  app.delete('/departments/:id', manage, async (req, reply) => {
    const { id } = z.object({ id: z.coerce.number().int() }).parse(req.params);
    const [before] = await db.select().from(departments).where(eq(departments.id, id));
    if (!before) throw new NotFoundError('Department not found');
    const uses: string[] = [];
    const add = (n: number, one: string, many: string) => {
      if (n > 0) uses.push(`${n} ${n === 1 ? one : many}`);
    };
    add((await db.select({ n: count() }).from(designations).where(eq(designations.departmentId, id)))[0].n, 'designation', 'designations');
    add((await db.select({ n: count() }).from(employees).where(eq(employees.departmentId, id)))[0].n, 'employee record', 'employee records');
    add((await db.select({ n: count() }).from(applications).where(eq(applications.departmentId, id)))[0].n, 'application', 'applications');
    add((await db.select({ n: count() }).from(applyLinks).where(eq(applyLinks.departmentId, id)))[0].n, 'application link', 'application links');
    if (uses.length) throw new ConflictError(`Still in use by ${uses.join(', ')}. Move or delete those first, or keep the department retired`);
    await db.delete(departments).where(eq(departments.id, id));
    await writeAudit(db, req, { action: 'delete', entity: 'department', entityId: id, summary: `deleted the ${before.name} department`, before });
    return reply.status(204).send();
  });

  /** Bring this company to the standard structure and take away the old starter designations. */
  app.post('/standard-structure', manage, async (req) => {
    const result = await applyStandardStructure();
    await writeAudit(db, req, {
      action: 'update',
      entity: 'department',
            summary: `applied the standard structure: ${result.designationsAdded} designations added, ${result.designationsRemoved} old ones removed, ${result.employeesMoved} employees moved`,
      after: result,
    });
    return result;
  });
}
