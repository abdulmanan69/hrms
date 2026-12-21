/** Typed fetchers and shapes for the Recruitment / ATS API (/api/v1/recruitment). */
import { api, downloadUrl, type Paged } from '../lib/api';
import type { ElsewhereRecord } from '../components/Elsewhere';
import type { CandidateDocument, HereRecord, Intake } from './apply';

export const STAGES = [
  'application_received',
  'screening',
  'interview_scheduled',
  'interview_completed',
  'feedback_received',
  'offer_made',
  'offer_accepted',
  'offer_rejected',
  'hired',
  'onboarding',
] as const;
export type Stage = (typeof STAGES)[number];

/** No longer used by the pipeline; old stage history still names them. */
export const RETIRED_STAGES: Stage[] = ['screening', 'feedback_received'];
/** The stages an application can be at today. */
export const LIVE_STAGES: Stage[] = STAGES.filter((s) => !RETIRED_STAGES.includes(s));

/** Columns of the pipeline board. */
export const BOARD_STAGES: Stage[] = LIVE_STAGES.slice(0, 5);

/** Stages shown on the progress strip; offer_rejected is a branch, not a step. */
export const STRIP_STAGES: Stage[] = LIVE_STAGES.filter((s) => s !== 'offer_rejected');

export const STATUSES = ['pending', 'screening', 'interviewed', 'offered', 'rejected', 'hired'] as const;
export type Status = (typeof STATUSES)[number];
/** Statuses to filter by; 'screening' went with its stage. */
export const LIVE_STATUSES: Status[] = STATUSES.filter((s) => s !== 'screening');

export const SOURCE_HINT = 'e.g. VDAD, TMC100753, referral';

export type Mode = 'phone' | 'online' | 'in_person';
export type Outcome = 'positive' | 'neutral' | 'negative';
export type Channel = 'email' | 'whatsapp' | 'call';
export type Direction = 'inbound' | 'outbound';

export const MODE_LABEL: Record<Mode, string> = { phone: 'Phone', online: 'Online', in_person: 'In person' };
export const CHANNEL_LABEL: Record<Channel, string> = { email: 'Email', whatsapp: 'WhatsApp', call: 'Call' };

export function candidateCode(id: number): string {
  return `C-${String(id).padStart(5, '0')}`;
}

export function isClosed(status: Status): boolean {
  return status === 'rejected' || status === 'hired';
}

/* ------------------------------------------------------------------ */
/* Shapes                                                               */
/* ------------------------------------------------------------------ */

export interface RecruitUser {
  id: number;
  name: string;
  email: string;
  recruiter: boolean;
}

export interface BoardItem {
  applicationId: number;
  candidateId: number;
  name: string;
  positionApplied: string;
  stage: Stage;
  status: Status;
  priorityRank: number | null;
  ownerId: number | null;
  ownerName: string | null;
  nextFollowupDate: string | null;
  daysInStage: number;
}

export interface Board {
  today: string;
  columns: Array<{ stage: Stage; label: string; items: BoardItem[] }>;
  hired: { total: number; thisMonth: number };
}

export interface CandidateRow {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  city: string | null;
  country: string | null;
  source: string | null;
  createdAt: string;
  applicationId: number | null;
  positionApplied: string | null;
  applicationDate: string | null;
  status: Status | null;
  currentStage: Stage | null;
  nextFollowupDate: string | null;
  hiredSipId: string | null;
  ownerId: number | null;
  ownerName: string | null;
  applicationCount: number;
}

export interface CandidateFilters {
  search?: string;
  position?: string;
  status?: string;
  stage?: string;
  source?: string;
  ownerId?: number | string;
  from?: string;
  to?: string;
}

export interface CandidateInput {
  firstName: string;
  middleInitial?: string | null;
  lastName: string;
  email?: string | null;
  phone?: string | null;
  altPhone?: string | null;
  address1?: string | null;
  address2?: string | null;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  country?: string | null;
  gender?: string | null;
  dateOfBirth?: string | null;
  cnic?: string | null;
  source?: string | null;
  notes?: string | null;
}

export interface ApplicationInput {
  positionApplied: string;
  departmentId?: number | null;
  applicationDate?: string;
  priorityRank?: number | null;
  ownerRecruiterId?: number | null;
  nextFollowupDate?: string | null;
}

export interface Candidate extends Required<CandidateInput> {
  id: number;
  /** set when the person has a photo; changes when the photo does */
  photoStored?: string | null;
  code: string;
  name: string;
  cnic: string | null;
  createdAt: string;
}

export interface Application {
  id: number;
  positionApplied: string;
  departmentId: number | null;
  departmentName: string | null;
  applicationDate: string;
  status: Status;
  currentStage: Stage;
  priorityRank: number | null;
  ownerId: number | null;
  ownerName: string | null;
  nextFollowupDate: string | null;
  hiredSipId: string | null;
  /** set when the applicant sent this application through an application link */
  applyLinkId?: number | null;
  linkLabel?: string | null;
  intake?: Intake | null;
  offer?: Offer | null;
  /** the link the candidate opens to sign the offer; only for those who may send it */
  offerPath?: string | null;
  /** this user may set the offer: a recruiter, or an interviewer of this application */
  canOffer?: boolean;
  daysInStage: number;
  createdAt: string;
  updatedAt: string;
}

/** The offer on an application and, once the candidate signed it, when and under what name. */
export interface Offer {
  /** monthly gross, PKR */
  amount: number;
  joiningDate: string | null;
  trainingStart?: string | null;
  trainingEnd?: string | null;
  /** PKR a month paid in place of the salary during training */
  stipend?: number | null;
  terms: string;
  madeByName: string | null;
  madeAt: string;
  acceptedAt: string | null;
  signedName: string | null;
  documentId: number | null;
}

export interface OfferInput {
  amount: number;
  joiningDate?: string | null;
  trainingStart?: string | null;
  trainingEnd?: string | null;
  /** PKR a month paid in place of the salary during training */
  stipend?: number | null;
  terms?: string | null;
  saveTerms?: boolean;
}

/** What the candidate sees on the offer link. */
export interface PublicOffer {
  company: string;
  logo?: string | null;
  name: string;
  position: string;
  amount: number;
  joiningDate: string | null;
  trainingStart?: string | null;
  trainingEnd?: string | null;
  /** PKR a month paid in place of the salary during training */
  stipend?: number | null;
  terms: string;
  offeredOn: string;
  state: 'open' | 'accepted' | 'closed';
  acceptedAt: string | null;
  signedName: string | null;
}

export interface StageEvent {
  id: number;
  applicationId: number;
  fromStage: Stage | null;
  toStage: Stage;
  note: string | null;
  userName: string | null;
  at: string;
}

export interface Interview {
  id: number;
  applicationId: number;
  candidateId?: number;
  candidateName?: string;
  positionApplied: string | null;
  stage?: Stage;
  scheduledAt: string;
  mode: Mode;
  interviewerIds: number[];
  interviewers: Array<{ id: number; name: string }>;
  outcome: Outcome | null;
  rating: number | null;
  feedbackNotes: string | null;
  followupAction: string | null;
  evaluation?: Evaluation | null;
  decision?: Decision | null;
  /** status of the application, on the interviews list */
  status?: Status;
  candidatePhone?: string | null;
  /** the candidate's newest CV, on the interviews list */
  cvId?: number | null;
}

/** What an interviewer scores, each 1 to 5. */
export const CRITERIA = [
  { key: 'experience', label: 'Relevant experience' },
  { key: 'communication', label: 'Communication skills' },
  { key: 'jobSkills', label: 'Job-related skills' },
  { key: 'customerService', label: 'Customer service ability' },
  { key: 'computer', label: 'Computer / MS Office skills' },
] as const;
export type Criterion = (typeof CRITERIA)[number]['key'];

export interface Evaluation {
  scores: Partial<Record<Criterion, number>>;
  strengths: string | null;
  concerns: string | null;
}

export const DECISION_STATUSES = ['under_review', 'shortlisted', 'selected', 'rejected', 'on_hold'] as const;
export type DecisionStatus = (typeof DECISION_STATUSES)[number];
export const DECISION_LABEL: Record<DecisionStatus, string> = {
  under_review: 'Under review',
  shortlisted: 'Shortlisted',
  selected: 'Selected',
  rejected: 'Rejected',
  on_hold: 'On hold',
};
export const NEXT_STEPS = ['reference_check', 'second_interview', 'offer_sent', 'onboarding'] as const;
export type NextStep = (typeof NEXT_STEPS)[number];
export const NEXT_STEP_LABEL: Record<NextStep, string> = {
  reference_check: 'Reference check',
  second_interview: 'Second interview',
  offer_sent: 'Offer sent',
  onboarding: 'Onboarding',
};

export interface Decision {
  status: DecisionStatus;
  date: string;
  reason: string | null;
  proposedSalary: number | null;
  joiningDate?: string | null;
  trainingStart?: string | null;
  trainingEnd?: string | null;
  /** PKR a month paid in place of the salary during training */
  stipend?: number | null;
  nextStep: NextStep | null;
  byName: string | null;
}

export interface DecisionInput {
  status: DecisionStatus;
  date?: string | null;
  reason?: string | null;
  proposedSalary?: number | null;
  joiningDate?: string | null;
  trainingStart?: string | null;
  trainingEnd?: string | null;
  /** PKR a month paid in place of the salary during training */
  stipend?: number | null;
  nextStep?: NextStep | null;
}

export interface Communication {
  id: number;
  channel: Channel;
  direction: Direction;
  subject: string | null;
  summary: string | null;
  occurredAt: string;
  nextFollowupDate: string | null;
  userName: string | null;
}

export interface CandidateDetail {
  candidate: Candidate;
  /** the same person as an employee of another company, matched on CNIC or phone */
  elsewhere: ElsewhereRecord[];
  /** the same person as an employee of this company (not the record hired from this candidate) */
  inCompany: HereRecord[];
  documents: CandidateDocument[];
  applications: Application[];
  stageHistory: StageEvent[];
  interviews: Interview[];
  communications: Communication[];
}

export interface Followup {
  applicationId: number;
  candidateId: number;
  name: string;
  positionApplied: string;
  stage: Stage;
  nextFollowupDate: string;
  ownerId: number | null;
  ownerName: string | null;
  lastContactAt: string | null;
  overdue: boolean;
  dueToday: boolean;
}

export interface Summary {
  totals: {
    candidates: number;
    applications: number;
    open: number;
    hired: number;
    rejected: number;
    followupsDue: number;
    interviewsUpcoming: number;
  };
  byStage: Array<{ stage: Stage; label: string; count: number }>;
  hiresThisMonth: number;
  month: string;
  recent: Array<{ id: number; at: string; userName: string | null; summary: string | null; entity: string; entityId: string | null }>;
}

export interface HireInput {
  dateOfJoining: string;
  departmentId: number;
  designationId: number;
  employmentStatus: 'probation' | 'contractual' | 'permanent';
  managerSipId?: string | null;
  cnic?: string | null;
  confirm?: boolean;
}

/* ------------------------------------------------------------------ */
/* Fetchers                                                             */
/* ------------------------------------------------------------------ */

const R = '/recruitment';

export const recruitmentApi = {
  users: () => api<{ data: RecruitUser[] }>(`${R}/users`).then((r) => r.data),
  positions: () => api<{ data: string[] }>(`${R}/positions`).then((r) => r.data),
  summary: () => api<Summary>(`${R}/summary`),
  board: (q: { position?: string; ownerId?: number | string; search?: string }) => api<Board>(`${R}/pipeline`, { query: q }),

  candidates: (q: CandidateFilters & { page: number; pageSize?: number }) =>
    api<Paged<CandidateRow>>(`${R}/candidates`, { query: { ...q } }),
  exportUrl: (q: CandidateFilters) => downloadUrl(`${R}/candidates/export.csv`, { ...q }),
  candidate: (id: number) => api<CandidateDetail>(`${R}/candidates/${id}`),
  createCandidate: (body: CandidateInput & { application: ApplicationInput; force?: boolean }) =>
    api<{ candidate: Candidate; application: Application }>(`${R}/candidates`, { method: 'POST', body }),
  updateCandidate: (id: number, body: Partial<CandidateInput> & { force?: boolean }) =>
    api<Candidate>(`${R}/candidates/${id}`, { method: 'PATCH', body }),
  deleteCandidate: (id: number) => api<{ ok: true }>(`${R}/candidates/${id}`, { method: 'DELETE' }),

  addApplication: (candidateId: number, body: ApplicationInput) =>
    api<Application>(`${R}/candidates/${candidateId}/applications`, { method: 'POST', body }),
  updateApplication: (id: number, body: Partial<ApplicationInput>) => api<Application>(`${R}/applications/${id}`, { method: 'PATCH', body }),
  moveStage: (id: number, body: { stage: Stage; note?: string | null; fromStage?: Stage }) =>
    api<Application>(`${R}/applications/${id}/stage`, { method: 'POST', body }),
  reject: (id: number, reason?: string | null) => api<Application>(`${R}/applications/${id}/reject`, { method: 'POST', body: { reason } }),
  hire: (id: number, body: HireInput) =>
    api<{ sipId: string; application: Application }>(`${R}/applications/${id}/hire`, { method: 'POST', body }),

  makeOffer: (id: number, body: OfferInput) => api<{ application: Application }>(`${R}/applications/${id}/offer`, { method: 'POST', body }),
  offerDefaults: () => api<{ terms: string }>(`${R}/offer/defaults`),

  interviews: (q: { scope: 'upcoming' | 'past' | 'all'; page: number; pageSize?: number; mode?: string; outcome?: string; search?: string; interviewerId?: number | string; from?: string; to?: string }) =>
    api<Paged<Interview>>(`${R}/interviews`, { query: q }),
  scheduleInterview: (body: { applicationId: number; scheduledAt: string; mode: Mode; interviewerIds: number[]; note?: string }) =>
    api<{ interview: Interview }>(`${R}/interviews`, { method: 'POST', body }),
  updateInterview: (
    id: number,
    body: Partial<{ scheduledAt: string; mode: Mode; interviewerIds: number[]; outcome: Outcome | null; rating: number | null; feedbackNotes: string | null; followupAction: string | null; offer: OfferInput; evaluation: Evaluation; decision: DecisionInput }>,
  ) => api<{ interview: Interview; application: Application }>(`${R}/interviews/${id}`, { method: 'PATCH', body }),

  logContact: (
    candidateId: number,
    body: { channel: Channel; direction: Direction; subject?: string | null; summary?: string | null; occurredAt?: string; nextFollowupDate?: string | null; applicationId?: number },
  ) => api<{ communication: Communication }>(`${R}/candidates/${candidateId}/communications`, { method: 'POST', body }),
  followups: (scope: 'due' | 'all' = 'due') => api<{ today: string; data: Followup[] }>(`${R}/followups`, { query: { scope } }),
};

/* ------------------------------------------------------------------ */
/* Shared lookups (other modules' endpoints, read only)                 */
/* ------------------------------------------------------------------ */

export interface Department {
  id: number;
  name: string;
  active: boolean;
}
export interface Designation {
  id: number;
  title: string;
  departmentId: number | null;
  departmentName: string | null;
  active: boolean;
}
export interface Person {
  sipId: string;
  name: string;
  status: string;
  departmentName: string | null;
  designationTitle: string | null;
}

export const orgApi = {
  departments: () => api<{ data: Department[] }>('/org/departments').then((r) => r.data),
  designations: () => api<{ data: Designation[] }>('/org/designations').then((r) => r.data),
  people: (search?: string) => api<{ data: Person[] }>('/org/people', { query: { search, status: 'active', limit: 200 } }).then((r) => r.data),
};
