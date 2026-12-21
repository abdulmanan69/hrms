/**
 * "On record at another company": when a person applies or is added here, HR
 * is told if the same person is, or was, an employee of a sister company on
 * this install: which company, their status, when they joined and, if they
 * left, when and why.
 *
 * A person is matched on CNIC or phone number, never on name or email. The lookup reads
 * across companies, so it runs on the unrestricted connection and gives back
 * only the few facts above, nothing else from the other company's record.
 */
import { and, desc, eq, inArray, ne, or, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { rootDb, type DbOrTx } from '../db/client.js';
import { auditTrail, companies, designations, employees, type EmployeeStatus, type EmploymentStatus } from '../db/schema.js';
import { fullName } from './people.js';

export interface PersonKeys {
  cnic?: string | null;
  phones?: Array<string | null | undefined>;
}

export type MatchedOn = 'CNIC' | 'phone';

export interface ElsewhereRecord {
  /** the other company's id, to ask for the full report (services/elsewhereReport.ts) */
  companyId: number;
  company: string;
  name: string;
  sipId: string;
  status: EmployeeStatus;
  employmentStatus: EmploymentStatus;
  designation: string | null;
  dateOfJoining: string;
  /** 'YYYY-MM-DD' the record was deactivated; null while pending or active */
  leftOn: string | null;
  leftReason: string | null;
  matchedOn: MatchedOn[];
}

const digitsOf = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '');

/** 13 digits of a CNIC, or null when it is not a full CNIC. */
export function cnicKey(v: string | null | undefined): string | null {
  const d = digitsOf(v);
  return d.length === 13 ? d : null;
}

/**
 * The last 10 digits of a phone, so 0300 1234567, +92 300 1234567 and
 * 923001234567 are the same number. Null when there are fewer than 10 digits.
 */
export function phoneKey(v: string | null | undefined): string | null {
  const d = digitsOf(v);
  return d.length >= 10 ? d.slice(-10) : null;
}

/** What a set of keys has in common with a stored record. */
export function matchedOn(keys: PersonKeys, rec: { cnic: string | null; phone: string | null; altPhone: string | null }): MatchedOn[] {
  const out: MatchedOn[] = [];
  const c = cnicKey(keys.cnic);
  if (c && c === cnicKey(rec.cnic)) out.push('CNIC');
  const mine = new Set((keys.phones ?? []).map(phoneKey).filter((p): p is string => !!p));
  if ([rec.phone, rec.altPhone].map(phoneKey).some((p) => p && mine.has(p))) out.push('phone');
  return out;
}

const digitsSql = (col: AnyPgColumn) => sql`regexp_replace(coalesce(${col}, ''), '\\D', '', 'g')`;

/** Employee records of the same person at every company except `exceptCompanyId`. */
export async function recordsElsewhere(keys: PersonKeys, exceptCompanyId: number): Promise<ElsewhereRecord[]> {
  const cnic = cnicKey(keys.cnic);
  const phones = [...new Set((keys.phones ?? []).map(phoneKey).filter((p): p is string => !!p))];
  const any: SQL[] = [];
  if (cnic) any.push(sql`${digitsSql(employees.cnic)} = ${cnic}`);
  for (const p of phones) {
    any.push(sql`right(${digitsSql(employees.phone)}, 10) = ${p}`);
    any.push(sql`right(${digitsSql(employees.altPhone)}, 10) = ${p}`);
  }
  if (any.length === 0) return [];

  const rows = await rootDb
    .select({
      companyId: employees.companyId,
      company: companies.name,
      sipId: employees.sipId,
      firstName: employees.firstName,
      middleInitial: employees.middleInitial,
      lastName: employees.lastName,
      cnic: employees.cnic,
      phone: employees.phone,
      altPhone: employees.altPhone,
      status: employees.status,
      employmentStatus: employees.employmentStatus,
      designation: designations.title,
      dateOfJoining: employees.dateOfJoining,
      deactivatedAt: employees.deactivatedAt,
    })
    .from(employees)
    .innerJoin(companies, eq(companies.id, employees.companyId))
    .leftJoin(designations, and(eq(designations.companyId, employees.companyId), eq(designations.id, employees.designationId)))
    .where(and(ne(employees.companyId, exceptCompanyId), or(...any)))
    .orderBy(desc(employees.dateOfJoining))
    .limit(20);
  if (rows.length === 0) return [];

  // why each one left: the reason typed when the record was deactivated, newest first
  const left = rows.filter((r) => r.status === 'inactive');
  const reasons = new Map<string, string>();
  if (left.length) {
    const audits = await rootDb
      .select({ companyId: auditTrail.companyId, sipId: auditTrail.entityId, reason: sql<string | null>`${auditTrail.after}->>'reason'` })
      .from(auditTrail)
      .where(
        and(
          eq(auditTrail.entity, 'employee'),
          eq(auditTrail.action, 'deactivate'),
          inArray(auditTrail.companyId, [...new Set(left.map((r) => r.companyId))]),
          inArray(auditTrail.entityId, [...new Set(left.map((r) => r.sipId))]),
        ),
      )
      .orderBy(desc(auditTrail.id));
    for (const a of audits) {
      const k = `${a.companyId}:${a.sipId}`;
      if (a.reason && !reasons.has(k)) reasons.set(k, a.reason);
    }
  }

  return rows.map((r) => ({
    companyId: r.companyId,
    company: r.company,
    name: fullName(r),
    sipId: r.sipId,
    status: r.status,
    employmentStatus: r.employmentStatus,
    designation: r.designation,
    dateOfJoining: r.dateOfJoining,
    leftOn: r.status === 'inactive' && r.deactivatedAt ? r.deactivatedAt.toISOString().slice(0, 10) : null,
    leftReason: r.status === 'inactive' ? (reasons.get(`${r.companyId}:${r.sipId}`) ?? null) : null,
    matchedOn: matchedOn(keys, r),
  }));
}

export interface HereRecord {
  sipId: string;
  name: string;
  status: EmployeeStatus;
  designation: string | null;
  dateOfJoining: string;
  leftOn: string | null;
  matchedOn: MatchedOn[];
}

/**
 * Employee records of the same person in this company: someone applying who
 * already works here, or used to. `tx` is the company's own connection.
 * `exceptCandidateId` leaves out the employee hired from that candidate.
 */
export async function recordsHere(tx: DbOrTx, keys: PersonKeys, exceptCandidateId?: number): Promise<HereRecord[]> {
  const cnic = cnicKey(keys.cnic);
  const phones = [...new Set((keys.phones ?? []).map(phoneKey).filter((p): p is string => !!p))];
  const any: SQL[] = [];
  if (cnic) any.push(sql`${digitsSql(employees.cnic)} = ${cnic}`);
  for (const p of phones) {
    any.push(sql`right(${digitsSql(employees.phone)}, 10) = ${p}`);
    any.push(sql`right(${digitsSql(employees.altPhone)}, 10) = ${p}`);
  }
  if (any.length === 0) return [];
  const rows = await tx
    .select({
      sipId: employees.sipId,
      firstName: employees.firstName,
      middleInitial: employees.middleInitial,
      lastName: employees.lastName,
      cnic: employees.cnic,
      phone: employees.phone,
      altPhone: employees.altPhone,
      status: employees.status,
      designation: designations.title,
      dateOfJoining: employees.dateOfJoining,
      deactivatedAt: employees.deactivatedAt,
      sourceCandidateId: employees.sourceCandidateId,
    })
    .from(employees)
    .leftJoin(designations, eq(designations.id, employees.designationId))
    .where(or(...any))
    .orderBy(desc(employees.dateOfJoining))
    .limit(10);
  return rows
    .filter((r) => exceptCandidateId == null || r.sourceCandidateId !== exceptCandidateId)
    .map((r) => ({
      sipId: r.sipId,
      name: fullName(r),
      status: r.status,
      designation: r.designation,
      dateOfJoining: r.dateOfJoining,
      leftOn: r.status === 'inactive' && r.deactivatedAt ? r.deactivatedAt.toISOString().slice(0, 10) : null,
      matchedOn: matchedOn(keys, r),
    }));
}

/** One line for a notification: "active at WaveTech since 2024-01-05". */
export function elsewhereLine(r: ElsewhereRecord): string {
  if (r.status === 'inactive') {
    return `left ${r.company}${r.leftOn ? ` on ${r.leftOn}` : ''}${r.leftReason ? ` (${r.leftReason})` : ''}, joined ${r.dateOfJoining}`;
  }
  return `${r.status === 'active' ? 'active' : 'pending activation'} at ${r.company}, joined ${r.dateOfJoining}`;
}
