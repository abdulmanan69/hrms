/** Application links: the public form applicants fill, and what HR sets up and sees (server: routes/apply.ts). */
import { API_BASE, ApiError, api, upload } from '../lib/api';

export const APPLY_FIELDS = ['email', 'altPhone', 'cnic', 'dateOfBirth', 'gender', 'address', 'city', 'cv', 'coverNote'] as const;
export type ApplyField = (typeof APPLY_FIELDS)[number];
export type FieldMode = 'hidden' | 'optional' | 'required';
export const QUESTION_TYPES = ['text', 'long', 'choice', 'yesno', 'number', 'date'] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

export const FIELD_LABEL: Record<ApplyField, string> = {
  email: 'Email',
  altPhone: 'Second phone number',
  cnic: 'CNIC number',
  dateOfBirth: 'Date of birth',
  gender: 'Gender',
  address: 'Address',
  city: 'City',
  cv: 'CV file',
  coverNote: 'About yourself',
};
export const QUESTION_TYPE_LABEL: Record<QuestionType, string> = {
  text: 'Short answer',
  long: 'Long answer',
  choice: 'Pick one',
  yesno: 'Yes or no',
  number: 'Number',
  date: 'Date',
};
export const MAX_QUESTIONS = 20;

export interface ApplyQuestion {
  id?: string;
  label: string;
  type: QuestionType;
  options: string[];
  required: boolean;
}

export interface ApplyFormSettings {
  title: string;
  intro: string;
  thanks: string;
  positions: string[];
  fields: Record<ApplyField, FieldMode>;
  questions: ApplyQuestion[];
  consent: string;
}

/** What the public page draws. */
export interface PublicApplyForm {
  company: string;
  /** the company logo as a data URL, when it has one */
  logo?: string | null;
  title: string;
  intro: string;
  /** set when the link is for one job */
  position: string | null;
  positions: string[];
  fields: Record<ApplyField, FieldMode>;
  questions: ApplyQuestion[];
  consent: string;
  maxUploadMb: number;
  cities: string[];
}

export interface ApplyLink {
  id: number;
  token: string;
  path: string;
  label: string;
  positionApplied: string | null;
  departmentId: number | null;
  departmentName: string | null;
  source: string | null;
  ownerRecruiterId: number | null;
  ownerName: string | null;
  active: boolean;
  expiresOn: string | null;
  createdAt: string;
  submissions: number;
  lastSubmissionAt: string | null;
  state: 'open' | 'closed' | 'expired';
}

export interface ApplyLinkInput {
  label: string;
  positionApplied?: string | null;
  departmentId?: number | null;
  source?: string | null;
  ownerRecruiterId?: number | null;
  expiresOn?: string | null;
  active?: boolean;
}

/** What was known about the applicant when the form arrived. */
export interface Intake {
  linkLabel: string;
  submittedAt: string;
  returning: boolean;
  coverNote: string | null;
  answers: Array<{ label: string; value: string }>;
  employeeHere: Array<{ sipId: string; name: string; status: string; dateOfJoining: string; leftOn: string | null }>;
  elsewhere: Array<{ company: string; status: string; dateOfJoining: string; leftOn: string | null }>;
}

export interface Submission extends Omit<Intake, 'linkLabel'> {
  applicationId: number;
  candidateId: number;
  code: string;
  name: string;
  phone: string | null;
  city: string | null;
  positionApplied: string;
  currentStage: string;
  status: string;
  applyLinkId: number | null;
  linkLabel: string | null;
  hasCv: boolean;
}

export interface CandidateDocument {
  id: number;
  type: 'resume' | 'offer_letter' | 'cnic' | 'cnic_back' | 'other';
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string;
  /** null when the applicant sent it through an application link */
  uploadedByName: string | null;
}

/** The same person as an employee of this company. */
export interface HereRecord {
  sipId: string;
  name: string;
  status: 'pending' | 'active' | 'inactive';
  designation: string | null;
  dateOfJoining: string;
  leftOn: string | null;
  matchedOn: Array<'CNIC' | 'phone'>;
}

const R = '/recruitment';
type FormView = { form: ApplyFormSettings; defaults: ApplyFormSettings };

export const applyApi = {
  logo: () => api<{ logo: string | null }>(`${R}/apply/logo`),
  saveLogo: (file: File) => upload<{ logo: string | null }>(`${R}/apply/logo`, file),
  removeLogo: () => api<{ logo: null }>(`${R}/apply/logo`, { method: 'DELETE' }),
  form: () => api<FormView>(`${R}/apply/form`),
  saveForm: (form: ApplyFormSettings) => api<FormView>(`${R}/apply/form`, { method: 'PUT', body: form }),
  links: () => api<{ data: ApplyLink[] }>(`${R}/apply/links`).then((r) => r.data),
  createLink: (body: ApplyLinkInput) => api<ApplyLink>(`${R}/apply/links`, { method: 'POST', body }),
  updateLink: (id: number, body: Partial<ApplyLinkInput>) => api<ApplyLink>(`${R}/apply/links/${id}`, { method: 'PATCH', body }),
  deleteLink: (id: number) => api<{ ok: true }>(`${R}/apply/links/${id}`, { method: 'DELETE' }),
  submissions: (linkId?: number) => api<{ data: Submission[] }>(`${R}/apply/submissions`, { query: { linkId } }).then((r) => r.data),

  photoUrl: (candidateId: number, stored: string) => `${API_BASE}${R}/candidates/${candidateId}/photo?v=${encodeURIComponent(stored)}`,
  setPhoto: (candidateId: number, file: File) => upload<{ photoStored: string }>(`${R}/candidates/${candidateId}/photo`, file),
  removePhoto: (candidateId: number) => api<{ photoStored: null }>(`${R}/candidates/${candidateId}/photo`, { method: 'DELETE' }),
  uploadDocument: (candidateId: number, file: File) => upload<{ document: CandidateDocument; photoSet?: boolean }>(`${R}/candidates/${candidateId}/documents`, file, { type: 'resume' }),
  deleteDocument: (candidateId: number, docId: number) => api<{ ok: true }>(`${R}/candidates/${candidateId}/documents/${docId}`, { method: 'DELETE' }),
  documentUrl: (candidateId: number, docId: number, download = false) =>
    `${API_BASE}${R}/candidates/${candidateId}/documents/${docId}/download${download ? '?download=1' : ''}`,

  /* the public page: no sign-in */
  publicForm: (token: string) => publicCall<PublicApplyForm>(`/public/apply/${encodeURIComponent(token)}`),
  send: (token: string, data: unknown, cv: File | null) => {
    const body = new FormData();
    // data first: the server reads it before the file stream
    body.append('data', JSON.stringify(data));
    if (cv) body.append('cv', cv);
    return publicCall<{ ok: true; thanks: string }>(`/public/apply/${encodeURIComponent(token)}`, { method: 'POST', body });
  },
};

/** A request from the public page: never touches the signed-in session handling. */
async function publicCall<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { ...init, credentials: 'omit' });
  } catch {
    throw new ApiError(0, 'offline', 'Could not reach the server. Check your internet and try again');
  }
  if (!res.ok) {
    let data: { error?: string; message?: string; details?: Record<string, string[]> } = {};
    try {
      data = await res.json();
    } catch {
      // not JSON
    }
    const message =
      res.status === 429 ? 'Too many tries from this connection. Wait a few minutes and send again' : res.status === 413 ? 'The file is too large' : (data.message ?? `Something went wrong (${res.status})`);
    throw new ApiError(res.status, data.error ?? 'request_error', message, data.details);
  }
  return res.json() as Promise<T>;
}

/** The address to send an applicant. */
export function applyUrl(link: { path: string }): string {
  return `${window.location.origin}${link.path}`;
}
