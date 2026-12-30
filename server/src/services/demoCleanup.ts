/**
 * Takes the demo set back out of a company (see db/seedDemo.ts
 * loadDemoIntoCompany). Demo people carry employees.remarks = 'Demo data' and
 * demo applicants candidates.notes = 'Demo data'; everything that hangs off
 * them goes with them. Real staff, their records and anything a real person
 * shares with a demo one (a payroll run, a manager) stay.
 */
import { and, eq, inArray, isNotNull, notExists, notInArray, sql } from 'drizzle-orm';
import { companies } from '../db/schema.js';
import { rootDb, runInCompany, type Tx } from '../db/client.js';
import {
  applications,
  attendanceDays,
  employeeShifts,
  candidateDocuments,
  candidates,
  communications,
  employeeDocuments,
  employeeLinks,
  employeeMetrics,
  employees,
  leaveApplications,
  leaveLedger,
  loansAdvances,
  payrollRuns,
  payslips,
  salaryStructures,
  perkAwards,
  sales,
  users,
} from '../db/schema.js';
import { DEMO_MARK } from '../db/seedDemo.js';
import { writeAudit } from '../lib/audit.js';
import { ConflictError, NotFoundError } from '../lib/errors.js';
import { runQuiet } from '../lib/quiet.js';
import { deleteUpload } from '../lib/uploads.js';

export interface DemoCounts {
  employees: number;
  candidates: number;
  payslips: number;
  /** payroll runs that hold demo people only, and so go completely */
  runsRemoved: number;
  /** runs that also hold real people: they stay, without the demo payslips */
  runsKept: number;
  /** people who are not demo data and are left untouched */
  realEmployees: number;
  /** demo people who have a sign-in; removal is refused while there are any */
  withSignIn: number;
}

const n = sql<number>`count(*)::int`;

async function demoIds(tx: Tx) {
  const staff = (await tx.select({ sipId: employees.sipId }).from(employees).where(eq(employees.remarks, DEMO_MARK))).map((e) => e.sipId);
  const cands = (await tx.select({ id: candidates.id }).from(candidates).where(eq(candidates.notes, DEMO_MARK))).map((c) => c.id);
  return { staff, cands };
}

async function count(tx: Tx): Promise<DemoCounts> {
  const { staff, cands } = await demoIds(tx);
  const [{ all }] = await tx.select({ all: n }).from(employees);
  const slips = staff.length ? await tx.select({ runId: payslips.runId }).from(payslips).where(inArray(payslips.sipId, staff)) : [];
  const runIds = [...new Set(slips.map((s) => s.runId))];
  let runsKept = 0;
  for (const runId of runIds) {
    const [{ others }] = await tx
      .select({ others: n })
      .from(payslips)
      .where(and(eq(payslips.runId, runId), notInArray(payslips.sipId, staff)));
    if (others > 0) runsKept++;
  }
  const [{ signIns }] = staff.length ? await tx.select({ signIns: n }).from(users).where(inArray(users.sipId, staff)) : [{ signIns: 0 }];
  return {
    employees: staff.length,
    candidates: cands.length,
    payslips: slips.length,
    runsRemoved: runIds.length - runsKept,
    runsKept,
    realEmployees: all - staff.length,
    withSignIn: signIns,
  };
}

/** What removing the demo data would take away, without changing anything. */
export async function demoCounts(companyId: number): Promise<DemoCounts> {
  return runInCompany(companyId, (tx) => count(tx));
}

/** Removes the demo set from one company. One transaction: all of it or none. */
export async function removeDemoFromCompany(companyId: number, actor: { userId: number | null; ip?: string | null }): Promise<DemoCounts> {
  const [company] = await rootDb.select().from(companies).where(eq(companies.id, companyId));
  if (!company) throw new NotFoundError('Company not found');
  return runQuiet(() =>
    runInCompany(companyId, async (tx) => {
      const before = await count(tx);
      if (before.employees === 0 && before.candidates === 0) throw new ConflictError(`${company.name} has no demo data`);
      if (before.withSignIn > 0) {
        throw new ConflictError(`${before.withSignIn} demo people have a sign-in. Remove those users first, then try again`);
      }
      const { staff, cands } = await demoIds(tx);

      if (staff.length) {
        // payroll: the demo payslips (their lines go with them), then runs left empty
        const runIds = [...new Set((await tx.select({ runId: payslips.runId }).from(payslips).where(inArray(payslips.sipId, staff))).map((s) => s.runId))];
        await tx.delete(loansAdvances).where(inArray(loansAdvances.sipId, staff));
        await tx.delete(payslips).where(inArray(payslips.sipId, staff));
        if (runIds.length) {
          await tx
            .delete(payrollRuns)
            .where(and(inArray(payrollRuns.id, runIds), notExists(tx.select({ x: sql`1` }).from(payslips).where(eq(payslips.runId, payrollRuns.id)))));
        }
        await tx.delete(salaryStructures).where(inArray(salaryStructures.sipId, staff));

        // leave, with any attachment files
        const leaveFiles = await tx
          .select({ stored: leaveApplications.attachmentStored })
          .from(leaveApplications)
          .where(and(inArray(leaveApplications.sipId, staff), isNotNull(leaveApplications.attachmentStored)));
        for (const f of leaveFiles) if (f.stored) await deleteUpload(f.stored, tx);
        await tx.delete(leaveApplications).where(inArray(leaveApplications.sipId, staff));
        await tx.delete(leaveLedger).where(inArray(leaveLedger.sipId, staff));

        await tx.delete(attendanceDays).where(inArray(attendanceDays.sipId, staff));
        await tx.delete(employeeShifts).where(inArray(employeeShifts.sipId, staff));
        await tx.delete(perkAwards).where(inArray(perkAwards.sipId, staff));
        await tx.delete(sales).where(inArray(sales.sipId, staff));
        await tx.delete(employeeMetrics).where(inArray(employeeMetrics.sipId, staff));
        await tx.delete(employeeLinks).where(inArray(employeeLinks.sipId, staff));
        const docs = await tx.select({ stored: employeeDocuments.storedName }).from(employeeDocuments).where(inArray(employeeDocuments.sipId, staff));
        for (const d of docs) await deleteUpload(d.stored, tx);
        await tx.delete(employeeDocuments).where(inArray(employeeDocuments.sipId, staff));

        // a real person managed by, or hired as, a demo one keeps their record without the pointer
        await tx.update(employees).set({ managerSipId: null }).where(inArray(employees.managerSipId, staff));
        await tx.update(applications).set({ hiredSipId: null }).where(inArray(applications.hiredSipId, staff));
        await tx.delete(employees).where(inArray(employees.sipId, staff));
      }

      if (cands.length) {
        // someone really hired from a demo applicant stays, without the link back
        await tx.update(employees).set({ sourceCandidateId: null }).where(inArray(employees.sourceCandidateId, cands));
        const docs = await tx.select({ stored: candidateDocuments.storedName }).from(candidateDocuments).where(inArray(candidateDocuments.candidateId, cands));
        for (const d of docs) await deleteUpload(d.stored, tx);
        await tx.delete(candidateDocuments).where(inArray(candidateDocuments.candidateId, cands));
        await tx.delete(communications).where(inArray(communications.candidateId, cands));
        // stage history and interviews go with the application
        await tx.delete(applications).where(inArray(applications.candidateId, cands));
        await tx.delete(candidates).where(inArray(candidates.id, cands));
      }

      await writeAudit(tx, actor, {
        action: 'delete',
        entity: 'company',
        entityId: companyId,
        summary: `removed the demo data: ${before.employees} people, ${before.candidates} applicants, ${before.payslips} payslips`,
        after: before,
      });
      return before;
    }),
  );
}
