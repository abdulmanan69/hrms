/**
 * The full record another company on this install holds on a person: who they
 * are, their job, why they left, salary, payslips, loans, leave, attendance,
 * sales, the record's history and every document.
 *
 * It is given only for a person the asking company is looking at: the record
 * must match that person's CNIC or phone number (services/elsewhere.ts), so
 * nobody can browse another company's staff. It reads across companies, so it
 * runs on the unrestricted connection with the other company's id on every
 * query. Opening a report is written to the audit trail of both companies.
 */
import { randomBytes } from 'node:crypto';
import { brotliDecompress } from 'node:zlib';
import { promisify } from 'node:util';
import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { rootDb } from '../db/client.js';
import {
  applications,
  attendanceDays,
  auditTrail,
  candidateDocuments,
  companies,
  departments,
  designations,
  employeeDocuments,
  employees,
  interviews,
  leaveApplications,
  leaveTypes,
  loansAdvances,
  payrollRuns,
  payslips,
  salaryStructures,
  sales,
  storedFiles,
  users,
} from '../db/schema.js';
import { matchedOn, type MatchedOn, type PersonKeys } from './elsewhere.js';
import { fullName } from './people.js';

const unbrotli = promisify(brotliDecompress);

export interface ReportDocument {
  /** opens the file for the person who asked for the report, for a short time */
  token: string;
  from: 'employee' | 'candidate';
  type: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string;
}

interface DocRef {
  userId: number;
  companyId: number;
  storedName: string;
  fileName: string;
  mimeType: string;
  expires: number;
}

/** Document tokens handed out with a report: random, for one user, 30 minutes. Lost on restart, which only means asking again. */
const tokens = new Map<string, DocRef>();
const TOKEN_MS = 30 * 60_000;

function tokenFor(ref: Omit<DocRef, 'expires'>): string {
  const now = Date.now();
  if (tokens.size > 5000) for (const [k, v] of tokens) if (v.expires < now) tokens.delete(k);
  const token = randomBytes(24).toString('base64url');
  tokens.set(token, { ...ref, expires: now + TOKEN_MS });
  return token;
}

/** The file behind a report's document token, null when the token is unknown, expired or someone else's. */
export async function reportDocument(token: string, userId: number): Promise<{ body: Buffer; fileName: string; mimeType: string } | null> {
  const ref = tokens.get(token);
  if (!ref || ref.userId !== userId || ref.expires < Date.now()) return null;
  const m = /^db:(\d+)$/.exec(ref.storedName);
  if (!m) return null;
  const [f] = await rootDb
    .select()
    .from(storedFiles)
    .where(and(eq(storedFiles.id, Number(m[1])), eq(storedFiles.companyId, ref.companyId)));
  if (!f) return null;
  return { body: f.encoding === 'br' ? await unbrotli(f.data) : f.data, fileName: ref.fileName, mimeType: f.mimeType };
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/**
 * The report on employee `sipId` of company `companyId`, for a user of
 * `askingCompanyId` who holds `keys`. Null when there is no such record in
 * another company, or it is not the same person.
 */
export async function elsewhereReport(keys: PersonKeys, askingCompanyId: number, userId: number, companyId: number, sipId: string) {
  if (companyId === askingCompanyId) return null;
  const manager = alias(employees, 'manager');
  const [row] = await rootDb
    .select({ e: employees, company: companies.name, department: departments.name, designation: designations.title, manager })
    .from(employees)
    .innerJoin(companies, eq(companies.id, employees.companyId))
    .leftJoin(departments, and(eq(departments.companyId, employees.companyId), eq(departments.id, employees.departmentId)))
    .leftJoin(designations, and(eq(designations.companyId, employees.companyId), eq(designations.id, employees.designationId)))
    .leftJoin(manager, and(eq(manager.companyId, employees.companyId), eq(manager.sipId, employees.managerSipId)))
    .where(and(eq(employees.companyId, companyId), eq(employees.sipId, sipId), ne(employees.companyId, askingCompanyId)));
  if (!row) return null;
  const e = row.e;
  const matched: MatchedOn[] = matchedOn(keys, e);
  if (matched.length === 0) return null;

  const mine = <T extends { companyId: unknown; sipId: unknown }>(t: T) => and(eq(t.companyId as never, companyId), eq(t.sipId as never, sipId));

  const history = await rootDb
    .select({ action: auditTrail.action, summary: auditTrail.summary, at: auditTrail.createdAt, by: users.name, reason: sql<string | null>`${auditTrail.after}->>'reason'` })
    .from(auditTrail)
    .leftJoin(users, eq(auditTrail.userId, users.id))
    .where(and(eq(auditTrail.companyId, companyId), eq(auditTrail.entity, 'employee'), eq(auditTrail.entityId, sipId)))
    .orderBy(desc(auditTrail.id))
    .limit(100);
  const left = e.status === 'inactive' ? history.find((h) => h.action === 'deactivate') : undefined;

  const salary = await rootDb.select().from(salaryStructures).where(mine(salaryStructures)).orderBy(desc(salaryStructures.effectiveFrom)).limit(24);
  const slips = await rootDb
    .select({ month: payrollRuns.periodMonth, status: payrollRuns.status, grossA: payslips.grossA, additions: payslips.totalAdditionsB, deductions: payslips.totalDeductionsC, net: payslips.netTotal })
    .from(payslips)
    .innerJoin(payrollRuns, and(eq(payrollRuns.companyId, payslips.companyId), eq(payrollRuns.id, payslips.runId)))
    .where(mine(payslips))
    .orderBy(desc(payrollRuns.periodMonth))
    .limit(36);
  const loans = await rootDb.select().from(loansAdvances).where(mine(loansAdvances)).orderBy(desc(loansAdvances.id)).limit(40);
  const leave = await rootDb
    .select({
      type: leaveTypes.name,
      startDate: leaveApplications.startDate,
      endDate: leaveApplications.endDate,
      totalDays: leaveApplications.totalDays,
      unpaidDays: leaveApplications.unpaidDays,
      status: leaveApplications.status,
      reason: leaveApplications.reason,
    })
    .from(leaveApplications)
    .leftJoin(leaveTypes, and(eq(leaveTypes.companyId, leaveApplications.companyId), eq(leaveTypes.id, leaveApplications.leaveTypeId)))
    .where(mine(leaveApplications))
    .orderBy(desc(leaveApplications.startDate))
    .limit(60);
  // days HR set by hand carry a status; a day a dialer reported is a day worked
  const attendance = await rootDb
    .select({
      month: sql<string>`to_char(${attendanceDays.day}, 'YYYY-MM')`,
      status: sql<string>`coalesce(${attendanceDays.status}, 'worked')`,
      days: sql<number>`count(distinct ${attendanceDays.day})::int`,
    })
    .from(attendanceDays)
    .where(mine(attendanceDays))
    .groupBy(sql`1`, sql`2`)
    .orderBy(sql`1 desc`)
    .limit(200);
  const sold = await rootDb
    .select({
      month: sql<string>`to_char(${sales.saleDate}, 'YYYY-MM')`,
      closer: sql<number>`count(*) filter (where ${sales.role} = 'closer' and ${sales.status} = 'confirmed')::int`,
      fronter: sql<number>`count(*) filter (where ${sales.role} = 'fronter' and ${sales.status} = 'confirmed')::int`,
      voided: sql<number>`count(*) filter (where ${sales.status} = 'void')::int`,
      cancelled: sql<number>`count(*) filter (where ${sales.cancelledOn} is not null and ${sales.status} = 'confirmed')::int`,
    })
    .from(sales)
    .where(mine(sales))
    .groupBy(sql`1`)
    .orderBy(sql`1 desc`)
    .limit(36);

  const docs: ReportDocument[] = [];
  const empDocs = await rootDb
    .select()
    .from(employeeDocuments)
    .where(and(mine(employeeDocuments), isNull(employeeDocuments.deletedAt)))
    .orderBy(desc(employeeDocuments.uploadedAt));
  for (const d of empDocs) {
    docs.push({
      token: tokenFor({ userId, companyId, storedName: d.storedName, fileName: d.fileName, mimeType: d.mimeType }),
      from: 'employee',
      type: d.type,
      fileName: d.fileName,
      mimeType: d.mimeType,
      sizeBytes: d.sizeBytes,
      uploadedAt: d.uploadedAt.toISOString(),
    });
  }
  // what the person sent when they applied there, and how their interviews went
  let interviewRows: Array<{ at: string; mode: string; outcome: string | null; rating: number | null; notes: string | null }> = [];
  if (e.sourceCandidateId != null) {
    const candDocs = await rootDb
      .select()
      .from(candidateDocuments)
      .where(and(eq(candidateDocuments.companyId, companyId), eq(candidateDocuments.candidateId, e.sourceCandidateId), isNull(candidateDocuments.deletedAt)))
      .orderBy(desc(candidateDocuments.uploadedAt));
    const seen = new Set(empDocs.map((d) => d.storedName));
    for (const d of candDocs) {
      if (seen.has(d.storedName)) continue;
      docs.push({
        token: tokenFor({ userId, companyId, storedName: d.storedName, fileName: d.fileName, mimeType: d.mimeType }),
        from: 'candidate',
        type: d.type,
        fileName: d.fileName,
        mimeType: d.mimeType,
        sizeBytes: d.sizeBytes,
        uploadedAt: d.uploadedAt.toISOString(),
      });
    }
    const apps = await rootDb.select({ id: applications.id }).from(applications).where(and(eq(applications.companyId, companyId), eq(applications.candidateId, e.sourceCandidateId)));
    if (apps.length) {
      const rows = await rootDb
        .select({ at: interviews.scheduledAt, mode: interviews.mode, outcome: interviews.outcome, rating: interviews.rating, notes: interviews.feedbackNotes })
        .from(interviews)
        .where(and(eq(interviews.companyId, companyId), inArray(interviews.applicationId, apps.map((a) => a.id))))
        .orderBy(asc(interviews.scheduledAt));
      interviewRows = rows.map((r) => ({ ...r, at: r.at.toISOString() }));
    }
  }

  return {
    company: row.company,
    matchedOn: matched,
    person: {
      sipId: e.sipId,
      name: fullName(e),
      cnic: e.cnic,
      email: e.email,
      phone: e.phone,
      altPhone: e.altPhone,
      address: [e.address1, e.address2, e.city, e.state, e.postalCode, e.country].filter(Boolean).join(', ') || null,
      gender: e.gender,
      dateOfBirth: e.dateOfBirth,
      bankName: e.bankName,
      accountNo: e.accountNo,
      remarks: e.remarks,
    },
    job: {
      status: e.status,
      employmentStatus: e.employmentStatus,
      department: row.department,
      designation: row.designation,
      manager: row.manager ? fullName(row.manager) : null,
      dateOfJoining: e.dateOfJoining,
      leftOn: e.status === 'inactive' && e.deactivatedAt ? e.deactivatedAt.toISOString().slice(0, 10) : null,
      leftReason: left?.reason ?? null,
    },
    salary: salary.map((s) => ({
      effectiveFrom: s.effectiveFrom,
      gross: s.grossSalary,
      basic: s.basicSalary,
      houseRent: s.houseRent,
      medical: s.medicalAllowance,
      note: s.note,
    })),
    payslips: slips,
    loans: {
      balance: loans[0]?.balanceAfter ?? 0,
      entries: loans.map((l) => ({ type: l.entryType, amount: l.amount, date: l.entryDate, note: l.note, balanceAfter: l.balanceAfter })),
    },
    leave,
    attendance,
    sales: sold,
    interviews: interviewRows,
    documents: docs,
    history: history.map((h) => ({ action: h.action, summary: h.summary, at: iso(h.at), by: h.by })),
  };
}

export type ElsewhereReport = NonNullable<Awaited<ReturnType<typeof elsewhereReport>>>;

/** Notes in the other company's audit trail that its record was opened, and by whom. */
export async function noteReportOpened(companyId: number, sipId: string, name: string, by: { name: string; company: string }, ip: string | null): Promise<void> {
  await rootDb.insert(auditTrail).values({
    companyId,
    userId: null,
    ip,
    action: 'view',
    entity: 'employee',
    entityId: sipId,
    summary: `${by.name} of ${by.company} opened the full record of ${name}, who is being looked at there`,
    after: { openedBy: by.name, company: by.company },
  });
}
