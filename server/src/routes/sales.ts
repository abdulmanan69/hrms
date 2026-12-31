/**
 * Sales and sales incentives. Mounted at /api/v1/sales.
 *
 *   GET  /sales/summary?month=          per person: sales by role and the incentive earned
 *   GET  /sales?month=&sipId=…          the sales themselves
 *   POST /sales                         record a sale by hand (closer, optional fronter)
 *   POST /sales/:id/void | /restore     take a sale out of the count, or put it back
 *   PUT  /sales/:id/details             client, discount, down payment, cancelled on, first payment on
 *   GET  /sales/plan, PUT /sales/plan   incentive slabs per role
 *   GET  /sales/rewards, PUT /sales/rewards   client-wise reward rules
 *   GET  /sales/clients                 the client names sales carry
 *   GET  /sales/people/:sipId?month=    one person's month (profile, self-service)
 *
 * Systems such as VICIdial report sales through /connect/:system/sales.
 * Sales of a month whose payroll is approved or paid no longer change.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { and, asc, count, desc, eq, gte, ilike, inArray, lte, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/client.js';
import { departments, designations, employees, perkAwards, sales } from '../db/schema.js';
import { assertCanReadEmployee, can, requirePermission } from '../auth/plugin.js';
import type { AuthContext } from '../auth/session.js';
import { writeAudit } from '../lib/audit.js';
import { isISODate, isMonth, monthBounds, monthOf, todayISO } from '../lib/dates.js';
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '../lib/errors.js';
import { offsetOf, pageMeta, paginationSchema } from '../lib/pagination.js';
import { employeeNameSql } from '../services/people.js';
import { closedMonths, incentiveOf, salesCounts } from '../services/sales.js';
import { planFor, structureOf } from '../services/incentives.js';
import { getSetting, setSetting, type IncentiveSettings, type RewardSettings } from '../services/settings.js';
import { monthLabel, pkr } from '../services/payrollService.js';

const month = z.string().refine(isMonth, 'Month is YYYY-MM');
const isoDate = z.string().refine(isISODate, 'Date is YYYY-MM-DD');
const role = z.enum(['closer', 'fronter']);
const idParam = z.object({ id: z.coerce.number().int().positive() });

const planSchema = z.object({
  mode: z.enum(['reached', 'stepped', 'daily']),
  slabs: z
    .array(z.object({ from: z.number().int().min(1).max(100_000), rate: z.number().int().min(0).max(10_000_000) }))
    .max(20)
    .refine((s) => new Set(s.map((x) => x.from)).size === s.length, 'Two slabs start at the same number of sales'),
  /** a sale cancelled more than this many days after the sale still counts; within them, it earns nothing */
  cancelPaidDays: z.number().int().min(0).max(3650).nullable().optional(),
});
const structureSchema = planSchema.extend({
  id: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1, 'Every structure needs a name').max(60),
  role,
  sipIds: z.array(z.string().trim().min(1)).max(2000),
});
const incentiveSchema = z.object({ closer: planSchema, fronter: planSchema, structures: z.array(structureSchema).max(40).default([]), includeInPayroll: z.boolean() });

const pkrAmount = z.number().int().min(0).max(100_000_000);
const tiers = z
  .array(z.object({ from: z.number().min(0).max(1_000_000_000), amount: pkrAmount }))
  .max(20)
  .refine((t) => new Set(t.map((x) => x.from)).size === t.length, 'Two steps start at the same number');
const rewardSchema = z.object({
  rules: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(40),
        name: z.string().trim().min(1, 'Every rule needs a name').max(80),
        enabled: z.boolean(),
        client: z.string().trim().max(120),
        role: z.enum(['closer', 'fronter', 'all']),
        sipIds: z.array(z.string().trim().min(1)).max(500),
        daysLimit: z.number().int().min(0).max(3650).nullable(),
        rewardPct: z.number().min(0).max(1000),
        grossTiers: tiers,
        discountTiers: z
          .array(z.object({ upTo: z.number().min(0).max(1_000_000_000), amount: pkrAmount }))
          .max(20)
          .refine((t) => new Set(t.map((x) => x.upTo)).size === t.length, 'Two discount steps have the same limit'),
        discountOn: z.enum(['current', 'last']),
        dpPctTiers: tiers,
        dpTargetTiers: tiers,
        deductCancelled: z.boolean(),
        dailyTiers: tiers.default([]),
        discountCountTiers: z
          .array(z.object({ sales: z.number().int().min(1).max(100_000), upTo: z.number().min(0).max(1_000_000_000), amount: pkrAmount }))
          .max(20)
          .default([]),
        firstPaymentPct: z.number().min(0).max(1000).default(0),
        dpCountTiers: z
          .array(z.object({ sales: z.number().int().min(1).max(100_000), from: z.number().min(0).max(1_000_000_000), amount: pkrAmount }))
          .max(20)
          .default([]),
      }),
    )
    .max(200)
    .refine((r) => new Set(r.map((x) => x.id)).size === r.length, 'Two rules have the same id'),
  awards: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(40),
        name: z.string().trim().min(1, 'Every award needs a name').max(80),
        amounts: z.array(pkrAmount).min(1, 'An award needs an amount').max(10),
        minSales: z.number().int().min(1).max(100_000).nullable(),
        every: z.enum(['week', 'month']),
      }),
    )
    .max(50)
    .refine((a) => new Set(a.map((x) => x.id)).size === a.length, 'Two awards have the same id')
    .default([]),
  management: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(40),
        name: z.string().trim().min(1, 'Every management perk needs a name').max(80),
        enabled: z.boolean(),
        sipIds: z.array(z.string().trim().min(1)).max(500),
        role,
        of: z.enum(['everyone', 'team', 'people']),
        fromSipIds: z.array(z.string().trim().min(1)).max(2000),
        mode: z.enum(['reached', 'stepped']),
        slabs: z
          .array(z.object({ from: z.number().int().min(1).max(1_000_000), rate: z.number().int().min(0).max(10_000_000) }))
          .max(20)
          .refine((s) => new Set(s.map((x) => x.from)).size === s.length, 'Two slabs start at the same number of sales'),
      }),
    )
    .max(50)
    .refine((m) => new Set(m.map((x) => x.id)).size === m.length, 'Two management perks have the same id')
    .default([]),
});

/** The details a reward rule looks at; a key left out is not changed. */
const detailFields = {
  client: z.string().trim().max(120).nullable().optional(),
  discount: z.number().min(0).max(1_000_000_000).nullable().optional(),
  downPayment: z.number().min(0).max(1_000_000_000).nullable().optional(),
  cancelledOn: isoDate.nullable().optional(),
  firstPaymentOn: isoDate.nullable().optional(),
};

/** Which sales rows the caller may see: all, their team and themselves, or nothing. */
function scope(auth: AuthContext): SQL | undefined {
  if (can(auth, 'sales.view')) return undefined;
  if (can(auth, 'team.view') && auth.sipId) return or(eq(employees.managerSipId, auth.sipId), eq(sales.sipId, auth.sipId));
  throw new ForbiddenError('Missing permission: sales.view or team.view');
}

async function assertOpen(saleDate: string) {
  const m = monthOf(saleDate);
  if ((await closedMonths(db)).has(m)) {
    throw new ConflictError(`${monthLabel(m)} payroll is approved, so its sales are final. Reopen the payroll run to change them`);
  }
}

const rowSelect = {
  id: sales.id,
  sipId: sales.sipId,
  name: employeeNameSql,
  department: departments.name,
  role: sales.role,
  saleDate: sales.saleDate,
  source: sales.source,
  context: sales.context,
  externalRef: sales.externalRef,
  externalUser: sales.externalUser,
  reference: sales.reference,
  amount: sales.amount,
  client: sales.client,
  discount: sales.discount,
  downPayment: sales.downPayment,
  cancelledOn: sales.cancelledOn,
  firstPaymentOn: sales.firstPaymentOn,
  note: sales.note,
  status: sales.status,
  voidReason: sales.voidReason,
  createdAt: sales.createdAt,
};

/** The names of the people on the structures, by SIP ID, for the slabs page. */
async function structureNames(plan: IncentiveSettings): Promise<Record<string, string>> {
  const ids = [...new Set((plan.structures ?? []).flatMap((s) => s.sipIds))];
  if (ids.length === 0) return {};
  const rows = await db.select({ sipId: employees.sipId, name: employeeNameSql }).from(employees).where(inArray(employees.sipId, ids));
  return Object.fromEntries(rows.map((r) => [r.sipId, r.name]));
}

export async function salesRoutes(app: FastifyInstance): Promise<void> {
  const manage = { preHandler: requirePermission('sales.manage') };

  /** Per person for one month, with the incentive each has earned so far. */
  app.get('/summary', async (req) => {
    const q = z.object({ month: month.default(todayISO().slice(0, 7)) }).parse(req.query);
    const where = scope(req.auth);
    const { start, end } = monthBounds(q.month);
    const inMonth = and(eq(sales.status, 'confirmed'), gte(sales.saleDate, start), lte(sales.saleDate, end), where);

    const perPerson = await db
      .select({
        sipId: sales.sipId,
        name: employeeNameSql,
        department: departments.name,
        designation: designations.title,
        closer: sql<number>`count(*) filter (where ${sales.role} = 'closer')::int`,
        fronter: sql<number>`count(*) filter (where ${sales.role} = 'fronter')::int`,
        value: sql<number>`coalesce(sum(${sales.amount}) filter (where ${sales.role} = 'closer'), 0)::int`,
      })
      .from(sales)
      .innerJoin(employees, eq(sales.sipId, employees.sipId))
      .leftJoin(departments, eq(employees.departmentId, departments.id))
      .leftJoin(designations, eq(employees.designationId, designations.id))
      .where(inMonth)
      .groupBy(sales.sipId, employees.firstName, employees.middleInitial, employees.lastName, departments.name, designations.title);

    const byDay = await db
      .select({
        date: sales.saleDate,
        closer: sql<number>`count(*) filter (where ${sales.role} = 'closer')::int`,
        fronter: sql<number>`count(*) filter (where ${sales.role} = 'fronter')::int`,
      })
      .from(sales)
      .innerJoin(employees, eq(sales.sipId, employees.sipId))
      .where(inMonth)
      .groupBy(sales.saleDate)
      .orderBy(asc(sales.saleDate));

    const [voided] = await db
      .select({ n: count() })
      .from(sales)
      .innerJoin(employees, eq(sales.sipId, employees.sipId))
      .where(and(eq(sales.status, 'void'), gte(sales.saleDate, start), lte(sales.saleDate, end), where));

    const plan = await getSetting(db, 'incentives');
    const counted = await salesCounts(db, q.month, perPerson.map((p) => p.sipId));
    const people = perPerson
      .map((p) => {
        const paid = counted.get(p.sipId) ?? { closer: p.closer, fronter: p.fronter };
        const inc = incentiveOf(paid, planFor(plan, p.sipId));
        return {
          ...p,
          // the sales the incentive is worked out on: without the cancelled ones that earn nothing
          closerCounted: paid.closer,
          fronterCounted: paid.fronter,
          closerStructure: structureOf(plan, p.sipId, 'closer')?.name ?? null,
          fronterStructure: structureOf(plan, p.sipId, 'fronter')?.name ?? null,
          closerIncentive: inc.closer.amount,
          fronterIncentive: inc.fronter.amount,
          incentive: inc.total,
          closerToNext: inc.closer.toNext,
          fronterToNext: inc.fronter.toNext,
        };
      })
      .sort((a, b) => b.closer - a.closer || b.fronter - a.fronter || a.name.localeCompare(b.name));

    return {
      month: q.month,
      closed: (await closedMonths(db)).has(q.month),
      plan,
      totals: {
        closer: people.reduce((n, p) => n + p.closer, 0),
        fronter: people.reduce((n, p) => n + p.fronter, 0),
        incentive: people.reduce((n, p) => n + p.incentive, 0),
        value: people.reduce((n, p) => n + p.value, 0),
        people: people.length,
        voided: voided.n,
      },
      byDay,
      people,
    };
  });

  app.get('/', async (req) => {
    const q = paginationSchema
      .extend({
        month: month.optional(),
        sipId: z.string().trim().optional(),
        role: role.optional(),
        status: z.enum(['confirmed', 'void']).optional(),
        source: z.string().trim().max(32).optional(),
        search: z.string().trim().max(100).optional(),
      })
      .parse(req.query);
    const bounds = q.month ? monthBounds(q.month) : null;
    const like = q.search ? `%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const where = and(
      scope(req.auth),
      bounds ? and(gte(sales.saleDate, bounds.start), lte(sales.saleDate, bounds.end)) : undefined,
      q.sipId ? eq(sales.sipId, q.sipId) : undefined,
      q.role ? eq(sales.role, q.role) : undefined,
      q.status ? eq(sales.status, q.status) : undefined,
      q.source ? eq(sales.source, q.source) : undefined,
      like ? or(ilike(sales.reference, like), ilike(sales.externalUser, like), ilike(employeeNameSql, like), ilike(sales.sipId, like)) : undefined,
    );
    const [{ n }] = await db.select({ n: count() }).from(sales).innerJoin(employees, eq(sales.sipId, employees.sipId)).where(where);
    const data = await db
      .select(rowSelect)
      .from(sales)
      .innerJoin(employees, eq(sales.sipId, employees.sipId))
      .leftJoin(departments, eq(employees.departmentId, departments.id))
      .where(where)
      .orderBy(desc(sales.saleDate), desc(sales.id))
      .limit(q.pageSize)
      .offset(offsetOf(q));
    return { data, meta: pageMeta(q, n) };
  });

  /** A sale entered by hand: one row for the closer, and one for the fronter when given. */
  app.post('/', manage, async (req, reply) => {
    const body = z
      .object({
        sipId: z.string().trim().min(1),
        fronterSipId: z.string().trim().min(1).optional().nullable(),
        saleDate: isoDate,
        reference: z.string().trim().max(120).optional().nullable(),
        amount: z.number().int().min(0).max(1_000_000_000).optional().nullable(),
        note: z.string().trim().max(500).optional().nullable(),
        client: detailFields.client,
        discount: detailFields.discount,
        downPayment: detailFields.downPayment,
      })
      .parse(req.body);
    if (body.saleDate > todayISO()) throw new ValidationError('The sale date is in the future');
    if (body.fronterSipId && body.fronterSipId === body.sipId) throw new ValidationError('The closer and the fronter are the same person');
    await assertOpen(body.saleDate);
    const sips = [body.sipId, ...(body.fronterSipId ? [body.fronterSipId] : [])];
    const found = await db.select({ sipId: employees.sipId, name: employeeNameSql }).from(employees).where(inArray(employees.sipId, sips));
    for (const s of sips) if (!found.some((f) => f.sipId === s)) throw new ValidationError(`No employee with SIP ID ${s}`);
    const nameOf = (s: string) => found.find((f) => f.sipId === s)!.name;

    const rows = await db
      .insert(sales)
      .values(
        sips.map((sipId, i) => ({
          sipId,
          role: i === 0 ? 'closer' : 'fronter',
          saleDate: body.saleDate,
          source: 'manual',
          reference: body.reference || null,
          amount: i === 0 ? (body.amount ?? null) : null,
          client: body.client || null,
          discount: body.discount ?? null,
          downPayment: body.downPayment ?? null,
          note: body.note || null,
          createdBy: req.auth.userId,
        })),
      )
      .returning();
    await writeAudit(db, req, {
      action: 'create',
      entity: 'sale',
      entityId: rows[0].id,
      summary: `recorded a sale for ${nameOf(body.sipId)}${body.fronterSipId ? `, fronted by ${nameOf(body.fronterSipId)}` : ''}${body.reference ? ` (${body.reference})` : ''}`,
      after: { sipId: body.sipId, fronterSipId: body.fronterSipId ?? null, saleDate: body.saleDate, reference: body.reference ?? null, amount: body.amount ?? null },
    });
    return reply.status(201).send({ data: rows });
  });

  async function setStatus(req: FastifyRequest, status: 'void' | 'confirmed') {
    const { id } = idParam.parse(req.params);
    const body = z.object({ reason: z.string().trim().max(300).optional() }).parse(req.body ?? {});
    const [row] = await db.select({ s: sales, name: employeeNameSql }).from(sales).innerJoin(employees, eq(sales.sipId, employees.sipId)).where(eq(sales.id, id));
    if (!row) throw new NotFoundError('Sale not found');
    if (row.s.status === status) return { data: row.s };
    if (status === 'void' && !body.reason) throw new ValidationError('Say why the sale is voided');
    await assertOpen(row.s.saleDate);
    const [after] = await db
      .update(sales)
      .set(
        status === 'void'
          ? { status, voidReason: body.reason!, voidedBy: req.auth.userId, updatedAt: new Date() }
          : { status, voidReason: null, voidedBy: null, updatedAt: new Date() },
      )
      .where(eq(sales.id, id))
      .returning();
    await writeAudit(db, req, {
      action: status === 'void' ? 'void' : 'restore',
      entity: 'sale',
      entityId: id,
      summary: `${status === 'void' ? 'voided' : 'restored'} a ${row.s.role === 'closer' ? 'sale' : 'fronter credit'} of ${row.name} on ${row.s.saleDate}${status === 'void' ? `: ${body.reason}` : ''}`,
      before: { status: row.s.status },
      after: { status, sipId: row.s.sipId, voidReason: after.voidReason },
    });
    return { data: after };
  }

  app.post('/:id/void', manage, (req) => setStatus(req, 'void'));
  app.post('/:id/restore', manage, (req) => setStatus(req, 'confirmed'));

  /**
   * The details the reward rules look at. A sale a system reported has a
   * closer row and a fronter row: both take the change. Allowed in a closed
   * month too, because a cancellation or a first payment comes later; the
   * approved payslips keep their amounts.
   */
  app.put('/:id/details', manage, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = z.object(detailFields).parse(req.body);
    const [row] = await db.select({ s: sales, name: employeeNameSql }).from(sales).innerJoin(employees, eq(sales.sipId, employees.sipId)).where(eq(sales.id, id));
    if (!row) throw new NotFoundError('Sale not found');
    for (const k of ['cancelledOn', 'firstPaymentOn'] as const) {
      const d = body[k];
      if (!d) continue;
      if (d < row.s.saleDate) throw new ValidationError(`${k === 'cancelledOn' ? 'The cancellation' : 'The first payment'} is before the sale date`);
      if (d > todayISO()) throw new ValidationError(`${k === 'cancelledOn' ? 'The cancellation' : 'The first payment'} is in the future`);
    }
    const set = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined).map(([k, v]) => [k, v === '' ? null : v]));
    if (Object.keys(set).length === 0) return { data: row.s };
    const pair = row.s.externalRef
      ? and(eq(sales.source, row.s.source), eq(sales.context, row.s.context), eq(sales.externalRef, row.s.externalRef))
      : eq(sales.id, id);
    await db.update(sales).set({ ...set, updatedAt: new Date() }).where(pair);
    const [after] = await db.select().from(sales).where(eq(sales.id, id));
    const pick = (s: typeof row.s) => ({ client: s.client, discount: s.discount, downPayment: s.downPayment, cancelledOn: s.cancelledOn, firstPaymentOn: s.firstPaymentOn });
    await writeAudit(db, req, {
      action: 'update',
      entity: 'sale',
      entityId: id,
      summary: `changed the details of a sale of ${row.name} on ${row.s.saleDate}${body.cancelledOn ? `: cancelled on ${body.cancelledOn}` : ''}`,
      before: pick(row.s),
      after: pick(after),
    });
    return { data: after };
  });

  app.get('/clients', async (req) => {
    if (!can(req.auth, 'sales.view') && !can(req.auth, 'sales.manage')) throw new ForbiddenError('Missing permission: sales.view');
    const rows = await db.selectDistinct({ client: sales.client }).from(sales).where(sql`${sales.client} is not null and ${sales.client} <> ''`).orderBy(asc(sales.client)).limit(500);
    // the list the CRM sent, and any client a sale carries that is not on it
    const sent = await getSetting(db, 'saleClients');
    const seen = new Set<string>();
    const data = [...sent.names, ...rows.map((r) => r.client!)].filter((c) => !seen.has(c.toLowerCase()) && seen.add(c.toLowerCase())).sort((a, b) => a.localeCompare(b));
    return { data, sent: { count: sent.names.length, system: sent.system ?? null, updatedAt: sent.updatedAt ?? null } };
  });

  app.get('/rewards', async (req) => {
    if (!can(req.auth, 'sales.view') && !can(req.auth, 'sales.manage')) throw new ForbiddenError('Missing permission: sales.view');
    return getSetting(db, 'saleRewards');
  });

  app.put('/rewards', manage, async (req) => {
    const body = rewardSchema.parse(req.body) as RewardSettings;
    const management = body.management ?? [];
    for (const m of management) {
      m.slabs.sort((a, b) => a.from - b.from);
      m.sipIds = [...new Set(m.sipIds)];
      m.fromSipIds = m.of === 'people' ? [...new Set(m.fromSipIds)] : [];
    }
    const named = [...new Set([...body.rules.flatMap((r) => r.sipIds), ...management.flatMap((m) => [...m.sipIds, ...m.fromSipIds])])];
    if (named.length) {
      const found = new Set((await db.select({ sipId: employees.sipId }).from(employees).where(inArray(employees.sipId, named))).map((e) => e.sipId));
      const missing = named.find((s) => !found.has(s));
      if (missing) throw new ValidationError(`No employee with SIP ID ${missing}`);
    }
    for (const r of body.rules) {
      for (const t of [r.grossTiers, r.dpPctTiers, r.dpTargetTiers, r.dailyTiers ?? []]) t.sort((a, b) => a.from - b.from);
      r.discountTiers.sort((a, b) => a.upTo - b.upTo);
    }
    const before = await getSetting(db, 'saleRewards');
    await setSetting(db, 'saleRewards', body, req.auth.userId);
    await writeAudit(db, req, {
      action: 'update',
      entity: 'incentive_plan',
      entityId: 'rewards',
      summary: `updated the perks (${body.rules.length} rule${body.rules.length === 1 ? '' : 's'}: ${body.rules.map((r) => r.name).join(', ') || 'none'}; ${(body.awards ?? []).length} award${(body.awards ?? []).length === 1 ? '' : 's'}: ${(body.awards ?? []).map((a) => a.name).join(', ') || 'none'}; ${management.length} management perk${management.length === 1 ? '' : 's'}: ${management.map((m) => m.name).join(', ') || 'none'})`,
      before,
      after: body,
    });
    return body;
  });

  /* ------------------------------ awards ------------------------------ */

  /** The prizes given for a month, with what each winner has sold so far against the bench. */
  app.get('/awards', async (req) => {
    if (!can(req.auth, 'sales.view') && !can(req.auth, 'sales.manage')) throw new ForbiddenError('Missing permission: sales.view');
    const q = z.object({ month: month.default(todayISO().slice(0, 7)) }).parse(req.query);
    const rows = await db
      .select({ id: perkAwards.id, sipId: perkAwards.sipId, name: employeeNameSql, awardId: perkAwards.awardId, award: perkAwards.name, place: perkAwards.place, amount: perkAwards.amount, minSales: perkAwards.minSales, note: perkAwards.note, source: perkAwards.source, createdAt: perkAwards.createdAt })
      .from(perkAwards)
      .innerJoin(employees, eq(perkAwards.sipId, employees.sipId))
      .where(eq(perkAwards.month, q.month))
      .orderBy(asc(perkAwards.name), asc(perkAwards.place), asc(perkAwards.id));
    const counted = await salesCounts(db, q.month, [...new Set(rows.map((r) => r.sipId))]);
    return {
      month: q.month,
      closed: (await closedMonths(db)).has(q.month),
      data: rows.map((r) => {
        const c = counted.get(r.sipId);
        const sold = (c?.closer ?? 0) + (c?.fronter ?? 0);
        return { ...r, sold, paid: r.minSales == null || sold >= r.minSales };
      }),
    };
  });

  app.post('/awards', manage, async (req) => {
    const body = z
      .object({ awardId: z.string().trim().min(1), sipId: z.string().trim().min(1), month, place: z.number().int().min(1).max(10), note: z.string().trim().max(200).nullable().optional() })
      .parse(req.body);
    if ((await closedMonths(db)).has(body.month)) throw new ValidationError(`${monthLabel(body.month)} payroll is approved, so no award can be added to it`);
    const type = ((await getSetting(db, 'saleRewards')).awards ?? []).find((a) => a.id === body.awardId);
    if (!type) throw new NotFoundError('Award not found. Save the awards first');
    const amount = type.amounts[body.place - 1];
    if (amount == null) throw new ValidationError(`${type.name} has ${type.amounts.length} place${type.amounts.length === 1 ? '' : 's'}`);
    const [emp] = await db.select({ sipId: employees.sipId, name: employeeNameSql }).from(employees).where(eq(employees.sipId, body.sipId));
    if (!emp) throw new NotFoundError(`No employee with SIP ID ${body.sipId}`);
    const [row] = await db
      .insert(perkAwards)
      .values({ sipId: body.sipId, month: body.month, awardId: type.id, name: type.name, place: body.place, amount, minSales: type.minSales, note: body.note || null, createdBy: req.auth.userId })
      .returning();
    await writeAudit(db, req, {
      action: 'create',
      entity: 'perk_award',
      entityId: row.id,
      summary: `gave ${emp.name} the award ${type.name} (place ${body.place}, ${pkr(amount)}) for ${monthLabel(body.month)}`,
      after: row,
    });
    return row;
  });

  app.delete('/awards/:id', manage, async (req) => {
    const { id } = idParam.parse(req.params);
    const [row] = await db.select().from(perkAwards).where(eq(perkAwards.id, id));
    if (!row) throw new NotFoundError('Award not found');
    if ((await closedMonths(db)).has(row.month)) throw new ValidationError(`${monthLabel(row.month)} payroll is approved, so its awards no longer change`);
    await db.delete(perkAwards).where(eq(perkAwards.id, id));
    await writeAudit(db, req, { action: 'delete', entity: 'perk_award', entityId: id, summary: `took back the award ${row.name} (${pkr(row.amount)}) of SIP ${row.sipId} for ${monthLabel(row.month)}`, before: row });
    return { ok: true };
  });

  app.get('/plan', async (req) => {
    if (!can(req.auth, 'sales.view') && !can(req.auth, 'sales.manage') && !can(req.auth, 'team.view') && !req.auth.sipId) {
      throw new ForbiddenError('Missing permission: sales.view');
    }
    const plan = await getSetting(db, 'incentives');
    // who is on which structure is for the people who run sales; anyone else gets the slabs they are paid by
    if (!can(req.auth, 'sales.view') && !can(req.auth, 'sales.manage')) {
      const { structures: _all, ...own } = req.auth.sipId ? planFor(plan, req.auth.sipId) : plan;
      return own;
    }
    return { ...plan, structures: plan.structures ?? [], names: await structureNames(plan) };
  });

  app.put('/plan', manage, async (req) => {
    const body = incentiveSchema.parse(req.body) as IncentiveSettings;
    for (const r of ['closer', 'fronter'] as const) body[r].slabs.sort((a, b) => a.from - b.from);
    const structures = body.structures ?? [];
    for (const s of structures) {
      s.slabs.sort((a, b) => a.from - b.from);
      s.sipIds = [...new Set(s.sipIds)];
    }
    if (new Set(structures.map((s) => s.id)).size !== structures.length) throw new ValidationError('Two structures have the same id');
    for (const r of ['closer', 'fronter'] as const) {
      const mine = structures.filter((s) => s.role === r);
      const names = mine.map((s) => s.name.toLowerCase());
      if (new Set(names).size !== names.length) throw new ValidationError(`Two ${r} structures have the same name`);
      const seen = new Map<string, string>();
      for (const s of mine) {
        for (const id of s.sipIds) {
          if (seen.has(id)) throw new ValidationError(`SIP ${id} is on two ${r} structures: ${seen.get(id)} and ${s.name}. A person can be on one`);
          seen.set(id, s.name);
        }
      }
    }
    const named = [...new Set(structures.flatMap((s) => s.sipIds))];
    if (named.length) {
      const found = new Set((await db.select({ sipId: employees.sipId }).from(employees).where(inArray(employees.sipId, named))).map((e) => e.sipId));
      const missing = named.find((s) => !found.has(s));
      if (missing) throw new ValidationError(`No employee with SIP ID ${missing}`);
    }
    const before = await getSetting(db, 'incentives');
    await setSetting(db, 'incentives', body, req.auth.userId);
    const describe = (p: IncentiveSettings['closer']) =>
      p.slabs.length ? p.slabs.map((s) => `${s.from}+ at ${pkr(s.rate)}`).join(', ') : 'none';
    await writeAudit(db, req, {
      action: 'update',
      entity: 'incentive_plan',
      entityId: 'sales',
      summary: `updated the sales incentive slabs (closer: ${describe(body.closer)}; fronter: ${describe(body.fronter)}${structures.length ? `; ${structures.map((s) => `${s.name} for ${s.sipIds.length} ${s.role}${s.sipIds.length === 1 ? '' : 's'}: ${describe(s)}`).join('; ')}` : ''})`,
      before,
      after: body,
    });
    return { ...body, names: await structureNames(body) };
  });

  /** One person's month: counts, incentive with its working, and the sales. */
  app.get('/people/:sipId', async (req) => {
    const { sipId } = z.object({ sipId: z.string().min(1) }).parse(req.params);
    const q = z.object({ month: month.default(todayISO().slice(0, 7)) }).parse(req.query);
    if (sipId !== req.auth.sipId && !can(req.auth, 'sales.view')) {
      if (!can(req.auth, 'team.view')) throw new ForbiddenError('Missing permission: sales.view');
      await assertCanReadEmployee(req.auth, sipId);
    }
    const { start, end } = monthBounds(q.month);
    const plan = await getSetting(db, 'incentives');
    const counts = (await salesCounts(db, q.month, [sipId])).get(sipId) ?? { closer: 0, fronter: 0 };
    const rows = await db
      .select(rowSelect)
      .from(sales)
      .innerJoin(employees, eq(sales.sipId, employees.sipId))
      .leftJoin(departments, eq(employees.departmentId, departments.id))
      .where(and(eq(sales.sipId, sipId), gte(sales.saleDate, start), lte(sales.saleDate, end)))
      .orderBy(desc(sales.saleDate), desc(sales.id))
      .limit(200);
    // the person sees the slabs they are paid by, not the whole setting with other people's names
    const { structures: _all, ...own } = planFor(plan, sipId);
    return {
      month: q.month,
      counts,
      incentive: incentiveOf(counts, own),
      plan: own,
      structure: { closer: structureOf(plan, sipId, 'closer')?.name ?? null, fronter: structureOf(plan, sipId, 'fronter')?.name ?? null },
      sales: rows,
    };
  });
}
