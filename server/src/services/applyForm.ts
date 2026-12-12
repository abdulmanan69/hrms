/**
 * The application form applicants fill through an application link.
 *
 * One form per company, kept as the `applyForm` setting. HR decides which of
 * the standard fields are asked (hidden, optional or required) and adds its
 * own questions. Name and phone are always asked: without them nobody can be
 * called back, and the phone is what recognises a returning applicant.
 */
import { z } from 'zod';
import { ValidationError } from '../lib/errors.js';
import { cnicSchema, optDate, phoneSchema } from './recruitment.js';

export const APPLY_FIELDS = ['email', 'altPhone', 'cnic', 'dateOfBirth', 'gender', 'address', 'city', 'cv', 'coverNote'] as const;
export type ApplyField = (typeof APPLY_FIELDS)[number];
export type FieldMode = 'hidden' | 'optional' | 'required';

export const QUESTION_TYPES = ['text', 'long', 'choice', 'yesno', 'number', 'date'] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];

export interface ApplyQuestion {
  /** stable id, so an answer keeps its question when the wording changes */
  id: string;
  label: string;
  type: QuestionType;
  /** for 'choice' */
  options: string[];
  required: boolean;
}

export interface ApplyFormSettings {
  title: string;
  intro: string;
  /** shown after the form is sent */
  thanks: string;
  /** offered when a link does not fix the position; empty = the applicant types it */
  positions: string[];
  fields: Record<ApplyField, FieldMode>;
  questions: ApplyQuestion[];
  /** a line the applicant must tick, e.g. "The information I gave is true"; empty = not asked */
  consent: string;
}

export const DEFAULT_APPLY_FORM: ApplyFormSettings = {
  title: 'Apply for a job',
  intro: 'Fill in your details and attach your CV. We will call you if you are shortlisted.',
  thanks: 'Thank you. We have your application and will contact you if you are shortlisted.',
  positions: [],
  fields: {
    email: 'optional',
    altPhone: 'hidden',
    cnic: 'optional',
    dateOfBirth: 'hidden',
    gender: 'optional',
    address: 'hidden',
    city: 'optional',
    cv: 'required',
    coverNote: 'optional',
  },
  questions: [
    { id: 'experience', label: 'How many years of work experience do you have?', type: 'number', options: [], required: true },
    { id: 'night_shift', label: 'Can you work the night shift?', type: 'yesno', options: [], required: true },
  ],
  consent: 'The information I have given is true and complete.',
};

export const MAX_QUESTIONS = 20;

const line = (max: number) => z.string().trim().max(max);
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || 'question';

const formSchema = z.object({
  title: line(120).min(1, 'Give the form a title'),
  intro: line(600),
  thanks: line(600).min(1, 'Write what applicants see after sending the form'),
  positions: z.array(line(80).min(1)).max(40),
  fields: z.object(Object.fromEntries(APPLY_FIELDS.map((f) => [f, z.enum(['hidden', 'optional', 'required'])])) as Record<ApplyField, z.ZodEnum<['hidden', 'optional', 'required']>>),
  questions: z
    .array(
      z.object({
        id: z.string().trim().max(40).optional(),
        label: line(200).min(1, 'A question needs its text'),
        type: z.enum(QUESTION_TYPES),
        options: z.array(line(80).min(1)).max(20).optional(),
        required: z.boolean(),
      }),
    )
    .max(MAX_QUESTIONS, `A form holds at most ${MAX_QUESTIONS} questions`),
  consent: line(300),
});

/** Checks a form sent from the builder and gives every question a unique id. */
export function cleanApplyForm(raw: unknown): ApplyFormSettings {
  const f = formSchema.parse(raw);
  const seen = new Set<string>();
  const questions: ApplyQuestion[] = f.questions.map((q) => {
    const options = [...new Set((q.options ?? []).map((o) => o.trim()).filter(Boolean))];
    if (q.type === 'choice' && options.length < 2) throw new ValidationError(`"${q.label}" needs at least two choices`);
    let id = q.id && /^[a-z0-9_]+$/.test(q.id) ? q.id : slug(q.label);
    for (let n = 2; seen.has(id); n++) id = `${id.replace(/_\d+$/, '')}_${n}`;
    seen.add(id);
    return { id, label: q.label, type: q.type, options: q.type === 'choice' ? options : [], required: q.required };
  });
  return { ...f, positions: [...new Set(f.positions)], questions };
}

/** A stored form with every key present, whatever an older save left out. */
export function normalizeApplyForm(stored: Partial<ApplyFormSettings> | null | undefined): ApplyFormSettings {
  const s = stored ?? {};
  return {
    ...DEFAULT_APPLY_FORM,
    ...s,
    fields: { ...DEFAULT_APPLY_FORM.fields, ...(s.fields ?? {}) },
    questions: Array.isArray(s.questions) ? s.questions : DEFAULT_APPLY_FORM.questions,
    positions: Array.isArray(s.positions) ? s.positions : [],
  };
}

export interface ApplySubmission {
  firstName: string;
  lastName: string;
  phone: string;
  email: string | null;
  altPhone: string | null;
  cnic: string | null;
  dateOfBirth: string | null;
  gender: 'male' | 'female' | 'other' | null;
  address1: string | null;
  city: string | null;
  coverNote: string | null;
  position: string | null;
  answers: Array<{ label: string; value: string }>;
}

/** Field problems, keyed the way the public form names its inputs. */
export class ApplyProblems extends ValidationError {
  constructor(public details: Record<string, string[]>) {
    super('Some answers need attention');
  }
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' || typeof v === 'boolean' ? String(v) : '');

/**
 * Checks what an applicant sent against the form as HR set it up.
 * `fixedPosition`: the link's own position, when it has one.
 */
export function readSubmission(form: ApplyFormSettings, raw: unknown, opts: { fixedPosition: string | null; hasCv: boolean }): ApplySubmission {
  const body = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const problems: Record<string, string[]> = {};
  const fail = (k: string, m: string) => {
    (problems[k] ??= []).push(m);
  };
  const asked = (f: ApplyField) => form.fields[f] !== 'hidden';
  const need = (f: ApplyField) => form.fields[f] === 'required';

  const firstName = text(body.firstName).slice(0, 60);
  const lastName = text(body.lastName).slice(0, 60);
  if (!firstName) fail('firstName', 'Enter your first name');
  if (!lastName) fail('lastName', 'Enter your last name');

  const parse = <T,>(key: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>, value: unknown, label: string): T | null => {
    const r = schema.safeParse(value);
    if (!r.success) {
      fail(key, `${label} ${r.error.issues[0]?.message ?? 'is not valid'}`);
      return null;
    }
    return r.data ?? null;
  };

  const phone = parse('phone', phoneSchema, body.phone, 'Phone') as string | null;
  if (!phone && !problems.phone) fail('phone', 'Enter your phone number');

  let email: string | null = null;
  if (asked('email')) {
    email = parse('email', z.preprocess((v) => (text(v) === '' ? null : v), z.string().trim().toLowerCase().email('must be a valid email address').max(160).nullable()), body.email, 'Email');
    if (need('email') && !email && !problems.email) fail('email', 'Enter your email address');
  }
  let altPhone: string | null = null;
  if (asked('altPhone')) {
    altPhone = parse('altPhone', phoneSchema, body.altPhone, 'Alternate phone') as string | null;
    if (need('altPhone') && !altPhone && !problems.altPhone) fail('altPhone', 'Enter a second phone number');
  }
  let cnic: string | null = null;
  if (asked('cnic')) {
    cnic = parse('cnic', cnicSchema, body.cnic, 'CNIC') as string | null;
    if (need('cnic') && !cnic && !problems.cnic) fail('cnic', 'Enter your CNIC number');
  }
  let dateOfBirth: string | null = null;
  if (asked('dateOfBirth')) {
    dateOfBirth = parse('dateOfBirth', optDate, body.dateOfBirth, 'Date of birth') as string | null;
    if (dateOfBirth && (dateOfBirth > new Date().toISOString().slice(0, 10) || dateOfBirth < '1930-01-01')) fail('dateOfBirth', 'Check your date of birth');
    if (need('dateOfBirth') && !dateOfBirth && !problems.dateOfBirth) fail('dateOfBirth', 'Enter your date of birth');
  }
  let gender: ApplySubmission['gender'] = null;
  if (asked('gender')) {
    const g = text(body.gender).toLowerCase();
    if (g === 'male' || g === 'female' || g === 'other') gender = g;
    else if (need('gender')) fail('gender', 'Choose one');
  }
  const address1 = asked('address') ? text(body.address).slice(0, 160) || null : null;
  if (need('address') && !address1) fail('address', 'Enter your address');
  const city = asked('city') ? text(body.city).slice(0, 80) || null : null;
  if (need('city') && !city) fail('city', 'Enter your city');
  const coverNote = asked('coverNote') ? text(body.coverNote).slice(0, 2000) || null : null;
  if (need('coverNote') && !coverNote) fail('coverNote', 'Write a few lines about yourself');
  if (need('cv') && !opts.hasCv) fail('cv', 'Attach your CV');

  let position = opts.fixedPosition;
  if (!position) {
    position = text(body.position).slice(0, 80) || null;
    if (!position) fail('position', form.positions.length ? 'Choose the job you are applying for' : 'Type the job you are applying for');
    else if (form.positions.length && !form.positions.includes(position)) fail('position', 'Choose one of the listed jobs');
  }

  const given = (body.answers && typeof body.answers === 'object' ? body.answers : {}) as Record<string, unknown>;
  const answers: ApplySubmission['answers'] = [];
  for (const q of form.questions) {
    const key = `q_${q.id}`;
    let v = text(given[q.id]).slice(0, q.type === 'long' ? 2000 : 300);
    if (!v) {
      if (q.required) fail(key, 'Please answer this');
      continue;
    }
    if (q.type === 'choice' && !q.options.includes(v)) {
      fail(key, 'Choose one of the options');
      continue;
    }
    if (q.type === 'yesno') {
      const yn = v.toLowerCase();
      if (yn !== 'yes' && yn !== 'no') {
        fail(key, 'Choose yes or no');
        continue;
      }
      v = yn === 'yes' ? 'Yes' : 'No';
    }
    if (q.type === 'number' && !/^-?\d+(\.\d+)?$/.test(v)) {
      fail(key, 'Enter a number');
      continue;
    }
    if (q.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) {
      fail(key, 'Enter a date');
      continue;
    }
    answers.push({ label: q.label, value: v });
  }

  if (form.consent && body.consent !== true && body.consent !== 'true') fail('consent', 'Please tick this box to send your application');

  if (Object.keys(problems).length) throw new ApplyProblems(problems);
  return { firstName, lastName, phone: phone!, email, altPhone, cnic, dateOfBirth, gender, address1, city, coverNote, position, answers };
}

/** What the public page needs to draw the form; nothing else about the company. */
export function publicForm(form: ApplyFormSettings, link: { positionApplied: string | null }, company: string, maxUploadMb: number, logo: string | null = null) {
  return {
    company,
    logo,
    title: form.title,
    intro: form.intro,
    position: link.positionApplied,
    positions: link.positionApplied ? [] : form.positions,
    fields: form.fields,
    questions: form.questions,
    consent: form.consent,
    maxUploadMb,
  };
}
