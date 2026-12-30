/** Typed fetchers for the employee register (server: routes/employees.ts). */
import { api, downloadUrl, upload, type Paged } from '../lib/api';
import type { ElsewhereRecord } from '../components/Elsewhere';

export type EmployeeStatus = 'pending' | 'active' | 'inactive';
export type EmploymentStatus = 'probation' | 'contractual' | 'permanent';
export type DocumentType = 'resume' | 'cnic' | 'cnic_back' | 'offer_letter' | 'contract' | 'increment_letter' | 'warning_letter' | 'other';

export const EMPLOYMENT_STATUSES: EmploymentStatus[] = ['probation', 'contractual', 'permanent'];
export const DOCUMENT_TYPES: DocumentType[] = ['resume', 'cnic', 'cnic_back', 'offer_letter', 'contract', 'increment_letter', 'warning_letter', 'other'];
/** 'cnic' is the front side: it is the copy an employee needs on file to go active */
export const DOCUMENT_LABELS: Record<DocumentType, string> = {
  resume: 'CV',
  cnic: 'CNIC front side',
  cnic_back: 'CNIC back side',
  offer_letter: 'Offer letter',
  contract: 'Contract letter',
  increment_letter: 'Increment letter',
  warning_letter: 'Warning letter',
  other: 'Other',
};

/** One row of a staff list, as text from the file (server: services/staffImport.ts). */
export interface StaffImportRow {
  sipId?: string;
  name?: string;
  department?: string;
  role?: string;
  dateOfJoining?: string;
  cnic?: string;
  trainingStart?: string;
  lastWorkingDay?: string;
  status?: string;
  gender?: string;
  petrolAmount?: string;
  salaryAmount?: string;
}
export interface StaffImportOutcome {
  dryRun: boolean;
  added: number;
  skipped: number;
  newDepartments: string[];
  newDesignations: string[];
  rows: Array<{
    line: number;
    name: string;
    sipId: string | null;
    department: string | null;
    role: string | null;
    status: 'active' | 'resigned' | 'terminated';
    salary: number;
    petrol: number;
    result: 'added' | 'skipped';
    problems: string[];
    notes: string[];
  }>;
}

export interface EmployeeRow {
  sipId: string;
  firstName: string;
  middleInitial: string | null;
  lastName: string;
  name: string;
  email: string | null;
  phone: string | null;
  departmentId: number | null;
  departmentName: string | null;
  designationId: number | null;
  designationTitle: string | null;
  managerSipId: string | null;
  managerName: string | null;
  employmentStatus: EmploymentStatus;
  status: EmployeeStatus;
  dateOfJoining: string;
}

export interface EmployeeDocument {
  id: number;
  type: DocumentType;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string;
  uploadedByName: string | null;
}

export interface EmployeeDetail {
  /** set when the person has a photo; changes when the photo does */
  photoStored?: string | null;
  /** the same person as an employee of another company; empty for people who may not see it */
  elsewhere?: ElsewhereRecord[];
  sipId: string;
  sourceCandidateId: number | null;
  firstName: string;
  middleInitial: string | null;
  lastName: string;
  name: string;
  /** cnic, dateOfBirth, bankName, accountNo are absent unless sensitiveVisible */
  cnic?: string | null;
  dateOfBirth?: string | null;
  bankName?: string | null;
  accountNo?: string | null;
  email: string | null;
  phone: string | null;
  altPhone: string | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
  gender: string | null;
  departmentId: number | null;
  departmentName: string | null;
  designationId: number | null;
  designationTitle: string | null;
  managerSipId: string | null;
  sittingPlan?: string | null;
  managerName: string | null;
  managerStatus: EmployeeStatus | null;
  employmentStatus: EmploymentStatus;
  dateOfJoining: string;
  status: EmployeeStatus;
  remarks: string | null;
  createdAt: string;
  updatedAt: string;
  deactivatedAt: string | null;
  sensitiveVisible: boolean;
  linkedUser: { id: number; email: string; name: string; status: string } | null;
  directReports: Array<{ sipId: string; name: string; status: EmployeeStatus }>;
  blockers: string[];
  requiredDocuments: DocumentType[];
  documents: EmployeeDocument[];
}

export interface EmployeeSummary {
  total: number;
  active: number;
  pending: number;
  inactive: number;
  byDepartment: Array<{ departmentId: number | null; departmentName: string | null; active: number; pending: number; total: number }>;
}

export interface EmployeeFilters {
  search?: string;
  departmentId?: string;
  designationId?: string;
  status?: string;
  employmentStatus?: string;
  managerSipId?: string;
  sort?: string;
  dir?: string;
  page?: number;
  pageSize?: number;
}

export interface HistoryRow {
  id: number;
  action: string;
  entity: string;
  entityId: string | null;
  summary: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  createdAt: string;
  userId: number | null;
  userName: string | null;
}

export interface BlockedEmployee {
  sipId: string;
  name: string;
  departmentName: string | null;
  designationTitle: string | null;
  dateOfJoining: string;
  missing: string[];
  missingTypes: DocumentType[];
  ready: boolean;
}

export interface DocumentListRow extends EmployeeDocument {
  sipId: string;
  employeeName: string;
  employeeStatus: EmployeeStatus;
}

export interface BulkResult {
  results: Array<{ sipId: string; name: string | null; ok: boolean; status: EmployeeStatus | null; message: string }>;
  succeeded: number;
  failed: number;
}

/** Body for create/update. Empty strings clear a field. */
export type EmployeeInput = Partial<{
  firstName: string;
  middleInitial: string | null;
  lastName: string;
  gender: string | null;
  dateOfBirth: string | null;
  cnic: string | null;
  email: string | null;
  phone: string | null;
  altPhone: string | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
  departmentId: number | null;
  designationId: number | null;
  managerSipId: string | null;
  sittingPlan: string | null;
  employmentStatus: EmploymentStatus;
  dateOfJoining: string;
  bankName: string | null;
  accountNo: string | null;
  remarks: string | null;
}>;

export type ContactInput = Pick<EmployeeInput, 'email' | 'phone' | 'altPhone' | 'address1' | 'address2' | 'city' | 'state' | 'postalCode' | 'country'>;

/* Lookups from /org (shared endpoints) */
export interface Department {
  id: number;
  name: string;
  sortOrder: number;
  active: boolean;
  headcount: number;
}
export interface Designation {
  id: number;
  title: string;
  departmentId: number | null;
  departmentName: string | null;
  /** group inside the department, such as "Fronter Team" */
  team: string | null;
  /** seniority inside the department: 1 is the most senior, 0 means not arranged */
  sortOrder: number;
  reportsToId: number | null;
  reportsToTitle: string | null;
  jobDescription: string | null;
  active: boolean;
  headcount: number;
}
export interface DesignationInput {
  title?: string;
  departmentId?: number | null;
  team?: string | null;
  sortOrder?: number;
  reportsToId?: number | null;
  jobDescription?: string | null;
  active?: boolean;
}
export interface StructureResult {
  departmentsAdded: number;
  departmentsRenamed: number;
  designationsAdded: number;
  designationsUpdated: number;
  designationsRemoved: number;
  departmentsRemoved: number;
  employeesMoved: number;
}
export interface Person {
  sipId: string;
  name: string;
  status: EmployeeStatus;
  departmentName: string | null;
  designationTitle: string | null;
}

const enc = encodeURIComponent;

export const employeesApi = {
  list: (f: EmployeeFilters) => api<Paged<EmployeeRow>>('/employees', { query: { ...f } }),
  summary: (f: EmployeeFilters) => api<EmployeeSummary>('/employees/summary', { query: { ...f, status: undefined, page: undefined } }),
  exportUrl: (f: EmployeeFilters) => downloadUrl('/employees/export', { ...f, page: undefined, pageSize: undefined }),
  get: (sipId: string) => api<EmployeeDetail>(`/employees/${enc(sipId)}`),
  create: (body: EmployeeInput & { sipId?: string }) => api<EmployeeDetail>('/employees', { method: 'POST', body }),
  changeSipId: (sipId: string, newSipId: string) => api<EmployeeDetail>(`/employees/${enc(sipId)}/change-sip-id`, { method: 'POST', body: { newSipId } }),
  update: (sipId: string, body: EmployeeInput) => api<EmployeeDetail>(`/employees/${enc(sipId)}`, { method: 'PATCH', body }),
  activate: (sipId: string) => api<EmployeeDetail>(`/employees/${enc(sipId)}/activate`, { method: 'POST' }),
  deactivate: (sipId: string, reason: string, lastWorkingDay?: string | null) =>
    api<EmployeeDetail>(`/employees/${enc(sipId)}/deactivate`, { method: 'POST', body: { reason, lastWorkingDay: lastWorkingDay || null } }),
  reactivate: (sipId: string, reason?: string) =>
    api<EmployeeDetail>(`/employees/${enc(sipId)}/reactivate`, { method: 'POST', body: reason ? { reason } : {} }),
  /** adds employees from a staff list; dryRun only checks the rows */
  importStaff: (rows: StaffImportRow[], dryRun: boolean) => api<StaffImportOutcome>('/employees/import', { method: 'POST', body: { rows, dryRun } }),
  bulkStatus: (sipIds: string[], action: 'activate' | 'deactivate', reason?: string) =>
    api<BulkResult>('/employees/bulk-status', { method: 'POST', body: { sipIds, action, reason } }),
  history: (sipId: string, page = 1) => api<Paged<HistoryRow>>(`/employees/${enc(sipId)}/history`, { query: { page, pageSize: 50 } }),

  /** address of the photo; `stored` (photoStored) makes the browser fetch a changed photo again */
  photoUrl: (sipId: string, stored: string) => downloadUrl(`/employees/${enc(sipId)}/photo`, { v: stored }),
  setPhoto: (sipId: string, file: File) => upload<EmployeeDetail>(`/employees/${enc(sipId)}/photo`, file),
  removePhoto: (sipId: string) => api<EmployeeDetail>(`/employees/${enc(sipId)}/photo`, { method: 'DELETE' }),
  uploadDocument: (sipId: string, type: DocumentType, file: File) =>
    upload<{ document: EmployeeDocument; blockers: string[]; photoSet?: boolean }>(`/employees/${enc(sipId)}/documents`, file, { type }),
  deleteDocument: (sipId: string, docId: number) =>
    api<{ ok: true; blockers: string[] }>(`/employees/${enc(sipId)}/documents/${docId}`, { method: 'DELETE' }),
  documentUrl: (sipId: string, docId: number, download = false) =>
    downloadUrl(`/employees/${enc(sipId)}/documents/${docId}/download`, download ? { download: 1 } : undefined),
  blocked: () => api<{ data: BlockedEmployee[] }>('/employees/documents/blocked'),
  documents: (q: { type?: string; search?: string; sipId?: string; page?: number }) =>
    api<Paged<DocumentListRow>>('/employees/documents', { query: { ...q, pageSize: 25 } }),

  me: () => api<EmployeeDetail>('/employees/me'),
  updateMe: (body: ContactInput) => api<EmployeeDetail>('/employees/me', { method: 'PATCH', body }),

  departments: () => api<{ data: Department[] }>('/org/departments'),
  designations: () => api<{ data: Designation[] }>('/org/designations'),
  people: (q: { search?: string; status?: string; limit?: number }) => api<{ data: Person[] }>('/org/people', { query: q }),
  createDepartment: (name: string) => api<Department>('/org/departments', { method: 'POST', body: { name } }),
  updateDepartment: (id: number, body: { name?: string; active?: boolean }) => api<Department>(`/org/departments/${id}`, { method: 'PATCH', body }),
  createDesignation: (body: DesignationInput & { title: string }) => api<Designation>('/org/designations', { method: 'POST', body }),
  updateDesignation: (id: number, body: DesignationInput) => api<Designation>(`/org/designations/${id}`, { method: 'PATCH', body }),
  deleteDepartment: (id: number) => api<void>(`/org/departments/${id}`, { method: 'DELETE' }),
  deleteDesignation: (id: number) => api<void>(`/org/designations/${id}`, { method: 'DELETE' }),
  applyStandardStructure: () => api<StructureResult>('/org/standard-structure', { method: 'POST' }),
};

/** Query keys: everything under ['employees'] so one invalidate refreshes the module. */
export const empKeys = {
  all: ['employees'] as const,
  list: (f: EmployeeFilters) => ['employees', 'list', f] as const,
  summary: (f: EmployeeFilters) => ['employees', 'summary', f] as const,
  detail: (sipId: string) => ['employees', 'detail', sipId] as const,
  history: (sipId: string) => ['employees', 'history', sipId] as const,
  me: ['employees', 'me'] as const,
  blocked: ['employees', 'blocked'] as const,
  documents: (q: object) => ['employees', 'documents', q] as const,
  departments: ['employees', 'org', 'departments'] as const,
  designations: ['employees', 'org', 'designations'] as const,
  people: (q: object) => ['employees', 'org', 'people', q] as const,
};
