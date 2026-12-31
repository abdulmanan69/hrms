/** Typed fetchers for the payroll module. Paths are relative to /api/v1. */
import { api, downloadUrl, type Paged } from '../lib/api';

export type RunStatus = 'draft' | 'approved' | 'paid';
export type Section = 'A' | 'B' | 'C';

export interface Run {
  id: number;
  periodMonth: string;
  status: RunStatus;
  daysOfMonth: number;
  workingDays: number;
  notes: string | null;
  createdAt: string;
  approvedAt: string | null;
  paidAt: string | null;
  headcount: number;
  totalA: number;
  totalB: number;
  totalC: number;
  totalNet: number;
}

export interface Skipped {
  sipId: string;
  name: string;
  reason: string;
}

export interface NegativeNet {
  sipId: string;
  name: string;
  net: number;
}

export interface RunPayslipRow {
  id: number;
  sipId: string;
  name: string;
  departmentName: string | null;
  designationTitle: string | null;
  paidDays: number;
  hasIncrement: boolean;
  notJoinedDays: number;
  unpaidDays: number;
  grossA: number;
  totalAdditionsB: number;
  totalDeductionsC: number;
  netTotal: number;
  warnings: string[];
}

export interface RunDetail {
  run: Run;
  ledger: Array<{ section: Section; lines: Array<{ component: string; amount: number }> }>;
  payslips: RunPayslipRow[];
}

export interface RatePeriod {
  structureId: number;
  from: string;
  to: string;
  monthlyGross: number;
  days: number;
  notJoined: number;
  unpaid: number;
  paidDays: number;
  amount: number;
}

export interface PayslipLine {
  id: number;
  section: Section;
  component: string;
  amount: number;
  isManual: boolean;
}

export interface Payslip {
  id: number;
  runId: number;
  periodMonth: string;
  runStatus: RunStatus;
  paidAt: string | null;
  sipId: string;
  company: string;
  /** the company logo as a data URL, or null */
  logo?: string | null;
  name: string;
  departmentName: string | null;
  designationTitle: string | null;
  employmentStatus: string;
  dateOfJoining: string;
  bankName: string | null;
  accountNo: string | null;
  cnic: string | null;
  basis: 'calendar' | 'working';
  daysOfMonth: number;
  calendarDays: number;
  workingDays: number;
  periods: RatePeriod[];
  warnings: string[];
  loan: { balanceBefore: number; deducted: number; balanceAfter: number; installment: number; given: Array<{ type: 'loan' | 'advance'; amount: number; date: string; note: string | null }> } | null;
  sales: { closer: number; fronter: number; closerIncentive: number; fronterIncentive: number } | null;
  /** client-wise rewards and the cancelled-sale deduction, each with its working */
  rewards?: Array<{ kind: 'percent' | 'gross' | 'discount' | 'discountCount' | 'dpCount' | 'daily' | 'firstPayment' | 'dpPercent' | 'dpTarget' | 'award' | 'management' | 'cancelled'; rule: string; role?: 'closer' | 'fronter'; basis: string; amount: number }>;
  currentSalaryDays: number;
  newSalaryDays: number;
  notJoinedDays: number;
  unpaidDays: number;
  grossA: number;
  totalAdditionsB: number;
  totalDeductionsC: number;
  netTotal: number;
  computedAt: string;
  lines: PayslipLine[];
  /** every standard line, also the ones at zero */
  fullLines: Array<{ section: Section; component: string; amount: number }>;
  attendance: { absent: number; halfDays: number; lates: number; days: number; amount: number; leaveDays: number; earlyLeft?: number; leave?: number; total?: number; adjusted?: number } | null;
  leaveUsed: Array<{ leaveTypeId: number; name: string; days: number }>;
  tax: {
    taxable: number | null;
    medicalExempt: number;
    withheld: number;
    working: { expectedYear: number; taxForYear: number; taxSoFar: number; monthsLeft: number } | null;
  };
}

export interface PayslipSummary {
  id: number;
  runId: number;
  periodMonth: string;
  runStatus: RunStatus;
  grossA: number;
  totalAdditionsB: number;
  totalDeductionsC: number;
  netTotal: number;
  unpaidDays: number;
  paidAt: string | null;
}

export interface Structure {
  id: number;
  sipId: string;
  effectiveFrom: string;
  basicSalary: number;
  houseRent: number;
  medicalAllowance: number;
  petrolAllowance: number;
  otherAllowance: number;
  grossSalary: number;
  /** section A components (name, amount); null on rows from before components existed */
  components: StructureComponent[] | null;
  pfApplicable: boolean;
  eobiApplicable: boolean;
  whtApplicable: boolean;
  note: string | null;
  createdAt: string;
}

export interface StructureComponent {
  key: string;
  name: string;
  amount: number;
}

export interface AComponent {
  key: string;
  name: string;
  percent: number;
}
export interface CatalogItem {
  name: string;
  amount: number | null;
}
export interface SalaryComponentSettings {
  sectionA: AComponent[];
  additions: CatalogItem[];
  deductions: CatalogItem[];
}

export const BASIC_KEY = 'basic';

/** A row's components: its own, or the five fixed amounts of an older row (zeros left out). */
export function partsOf(s: Structure): StructureComponent[] {
  if (s.components && s.components.length) return s.components;
  return [
    { key: 'basic', name: 'Basic', amount: s.basicSalary },
    { key: 'house_rent', name: 'House rent', amount: s.houseRent },
    { key: 'medical', name: 'Medical', amount: s.medicalAllowance },
    { key: 'petrol', name: 'Petrol', amount: s.petrolAllowance },
    { key: 'other', name: 'Other allowance', amount: s.otherAllowance },
  ].filter((c) => c.amount !== 0 || c.key === 'basic');
}

/** Same rule as the server: every part except Basic rounded, Basic takes the remainder. */
export function splitGross(gross: number, sectionA: AComponent[]): StructureComponent[] {
  const parts = sectionA.map((c) => ({ key: c.key, name: c.name, amount: c.key === BASIC_KEY ? 0 : Math.round((gross * c.percent) / 100) }));
  const basic = parts.find((p) => p.key === BASIC_KEY);
  if (basic) basic.amount = gross - parts.filter((p) => p.key !== BASIC_KEY).reduce((n, p) => n + p.amount, 0);
  return parts;
}

export interface StructureHistoryRow extends Structure {
  isCurrent: boolean;
  isFuture: boolean;
}

export interface EmployeeBrief {
  sipId: string;
  name: string;
  status: string;
  dateOfJoining: string;
  departmentName: string | null;
  designationTitle: string | null;
}

export interface StructureListRow extends EmployeeBrief {
  current: Structure | null;
  next: Structure | null;
  rows: number;
}

export interface NewStructure {
  sipId: string;
  effectiveFrom: string;
  grossSalary?: number;
  components?: Array<{ key?: string; name: string; amount: number }>;
  basicSalary?: number;
  houseRent?: number;
  medicalAllowance?: number;
  petrolAllowance?: number;
  otherAllowance?: number;
  pfApplicable: boolean;
  eobiApplicable: boolean;
  whtApplicable: boolean;
  note?: string;
}

export interface LoanRow {
  sipId: string;
  name: string;
  status: string;
  departmentName: string | null;
  balance: number;
  installment: number;
  lastEntryDate: string;
}

export interface LoanEntry {
  id: number;
  entryType: 'loan' | 'advance' | 'deduction' | 'waiver';
  amount: number;
  installment: number | null;
  entryDate: string;
  runId: number | null;
  periodMonth: string | null;
  note: string | null;
  balanceAfter: number;
  createdAt: string;
}

export interface WhtSlab {
  from: number;
  to: number | null;
  fixed: number;
  rate: number;
}

export interface PayrollRules {
  pfPercentOfBasic: number;
  eobiEmployeeAmount: number;
  whtSlabs: WhtSlab[];
  prorationBasis: 'calendar' | 'working';
  /** yearly = July to June as a whole; monthly = each month alone */
  taxMethod: 'yearly' | 'monthly';
  medicalExemptPercentOfBasic: number;
  attendance: AttendanceCutRules;
  overtime: { multiplier: number; hoursPerDay: number; base: 'gross' | 'basic' };
  weekendDays?: number[];
}
export interface AttendanceCutRules {
  enabled: boolean;
  absentDays: number;
  halfDayDays: number;
  latesPerCut: number;
  lateCutDays: number;
  /** absences use up paid leave before pay is cut */
  useLeaveFirst: boolean;
  /** most paid leave a month's absences may use; null = no limit */
  leaveDaysPerMonth?: number | null;
  /** days of pay one early leaving cuts */
  earlyLeftDays?: number;
  /** days taken off the month's total for everyone before pay is cut; null = not used */
  adjustmentDays?: number | null;
  /** with the adjustment: leave days count like absent days */
  countLeaveDays?: boolean;
  /** with the adjustment: a left-over part of a day below this is not cut */
  ignorePartBelow?: number | null;
}

export interface SalaryPanel {
  current: Structure | null;
  history: StructureHistoryRow[];
  loan: { balance: number; installment: number };
  payslips: PayslipSummary[];
}

export const B_COMPONENTS = [
  'Incentive',
  'Overtime',
  'Arrears',
  'Stipend',
  'Traveling allowance',
  'Bonus',
  'Gratuity',
  'Internet / mobile',
  'Waived amount',
];

export const payrollApi = {
  runs: () => api<{ data: Run[] }>('/payroll/runs'),
  createRun: (month: string) =>
    api<{ run: Run; skipped: Skipped[]; negative: NegativeNet[] }>('/payroll/runs', { method: 'POST', body: { month } }),
  run: (id: number) => api<RunDetail>(`/payroll/runs/${id}`),
  recompute: (id: number) =>
    api<{ run: Run; skipped: Skipped[]; removed: Skipped[]; negative: NegativeNet[] }>(`/payroll/runs/${id}/recompute`, { method: 'POST', body: {} }),
  approve: (id: number) => api<{ run: Run }>(`/payroll/runs/${id}/approve`, { method: 'POST', body: {} }),
  pay: (id: number) => api<{ run: Run }>(`/payroll/runs/${id}/pay`, { method: 'POST', body: {} }),
  /** `reason` is needed to reopen a run that is already paid */
  reopen: (id: number, reason?: string) => api<{ run: Run }>(`/payroll/runs/${id}/reopen`, { method: 'POST', body: reason ? { reason } : {} }),
  deleteRun: (id: number) => api<void>(`/payroll/runs/${id}`, { method: 'DELETE' }),
  exportUrl: (id: number) => downloadUrl(`/payroll/runs/${id}/export.csv`),
  bankUrl: (id: number) => downloadUrl(`/payroll/runs/${id}/bank.csv`),
  /** generated on request, never stored */
  runPdfUrl: (id: number) => downloadUrl(`/payroll/runs/${id}/payslips.pdf`),
  payslipPdfUrl: (id: number, download = true) => downloadUrl(`/payroll/payslips/${id}/pdf`, download ? { download: 1 } : undefined),

  payslip: (id: number) => api<Payslip>(`/payroll/payslips/${id}`),
  payslipDetails: (id: number) => api<PayslipDetails>(`/payroll/payslips/${id}/details`),
  salesCheck: (runId: number) => api<SalesCheck>(`/payroll/runs/${runId}/sales-check`),
  addLine: (id: number, body: { section: 'B' | 'C'; component: string; amount?: number; hours?: number }) =>
    api<Payslip>(`/payroll/payslips/${id}/lines`, { method: 'POST', body }),
  updateLine: (id: number, lineId: number, body: { component?: string; amount?: number }) =>
    api<Payslip>(`/payroll/payslips/${id}/lines/${lineId}`, { method: 'PATCH', body }),
  removeLine: (id: number, lineId: number) => api<Payslip>(`/payroll/payslips/${id}/lines/${lineId}`, { method: 'DELETE' }),

  myPayslips: () => api<{ data: PayslipSummary[] }>('/payroll/me/payslips'),
  salaryPanel: (sipId: string) => api<SalaryPanel>(`/payroll/employees/${encodeURIComponent(sipId)}/salary`),

  structures: (query: { page: number; search?: string; departmentId?: number | ''; missing?: boolean }) =>
    api<Paged<StructureListRow> & { meta: { missing: number } }>('/payroll/structures', {
      query: { page: query.page, search: query.search, departmentId: query.departmentId || undefined, missing: query.missing ? 'true' : undefined },
    }),
  structureHistory: (sipId: string) =>
    api<{ employee: EmployeeBrief; current: Structure | null; data: StructureHistoryRow[] }>(`/payroll/structures/${encodeURIComponent(sipId)}`),
  addStructure: (body: NewStructure) => api<Structure>('/payroll/structures', { method: 'POST', body }),
  components: () => api<SalaryComponentSettings>('/payroll/components'),
  saveComponents: (body: SalaryComponentSettings) => api<SalaryComponentSettings>('/payroll/components', { method: 'PUT', body }),
  deleteStructure: (id: number) => api<void>(`/payroll/structures/rows/${id}`, { method: 'DELETE' }),

  loans: (query: { search?: string; all?: boolean }) =>
    api<{ data: LoanRow[] }>('/payroll/loans', { query: { search: query.search, all: query.all ? 'true' : undefined } }),
  loanLedger: (sipId: string) =>
    api<{ employee: EmployeeBrief; balance: number; installment: number; data: LoanEntry[] }>(`/payroll/loans/${encodeURIComponent(sipId)}`),
  giveLoan: (body: { sipId: string; type: 'loan' | 'advance'; amount: number; installment: number; entryDate: string; note?: string }) =>
    api<LoanEntry>('/payroll/loans', { method: 'POST', body }),
  loanEntry: (sipId: string, body: { type: 'repayment' | 'waiver'; amount: number; entryDate: string; note?: string }) =>
    api<LoanEntry>(`/payroll/loans/${encodeURIComponent(sipId)}/entries`, { method: 'POST', body }),

  rules: () => api<PayrollRules>('/payroll/settings'),
  saveRules: (body: PayrollRules) => api<PayrollRules>('/payroll/settings', { method: 'PUT', body }),
};

export function people(search: string) {
  return api<{ data: Array<{ sipId: string; name: string; status: string; departmentName: string | null; designationTitle: string | null }> }>(
    '/org/people',
    { query: { search, status: 'all', limit: 20 } },
  );
}

export function departmentsList() {
  return api<{ data: Array<{ id: number; name: string; active: boolean; headcount: number }> }>('/org/departments');
}

/** What the payroll of a month does with a sale. */
export type SaleState = 'paid' | 'paidCancelled' | 'notPaid' | 'takenBack';

export interface SaleLine {
  id: number;
  role: 'closer' | 'fronter';
  saleDate: string;
  reference: string | null;
  client: string | null;
  amount: number | null;
  cancelledOn: string | null;
  state: SaleState;
  /** the month it was sold in, against the payslip's month */
  of: 'current' | 'last' | 'earlier';
}

/** Everything behind one payslip: the month day by day, the sales and the loan ledger. */
export interface PayslipDetails {
  payslipId: number;
  sipId: string;
  periodMonth: string;
  attendance: {
    timeZone: string;
    counts: Record<string, number>;
    days: Array<{ day: string; column: string | null; label: string; arrivalAt: string | null; departureAt: string | null; lateMinutes: number | null; earlyMinutes: number | null; note: string | null }>;
  };
  sales: {
    lines: SaleLine[];
    /** the counted sales the payslip was worked on */
    onPayslip: { closer: number; fronter: number };
    /** the counted sales as the records stand now */
    now: { closer: number; fronter: number };
    changed: boolean;
  };
  loan: { entries: Array<{ id: number; entryType: string; amount: number; entryDate: string; note: string | null; balanceAfter: number }> };
}

export interface SalesCheckRow {
  sipId: string;
  name: string;
  /** confirmed sales received for the month, cancelled ones included */
  closer: number;
  fronter: number;
  cancelled: number;
  voided: number;
  countedCloser: number;
  countedFronter: number;
  payslipId: number | null;
  payslipCloser: number | null;
  payslipFronter: number | null;
  /** changed = the payslip holds another count than the sales give now; noPayslip = counted sales and no payslip in the run */
  status: 'ok' | 'changed' | 'noPayslip';
}

export interface SalesCheck {
  month: string;
  runStatus: string;
  rows: SalesCheckRow[];
  flagged: number;
  totals: { received: number; cancelled: number; counted: number; onPayslips: number };
}
