import { describe, expect, it } from 'vitest';
import { ApplyProblems, DEFAULT_APPLY_FORM, cleanApplyForm, normalizeApplyForm, readSubmission, type ApplyFormSettings } from './applyForm.js';

const form: ApplyFormSettings = {
  ...DEFAULT_APPLY_FORM,
  positions: ['Sales agent', 'Team lead'],
  fields: { ...DEFAULT_APPLY_FORM.fields, cnic: 'required', email: 'optional', cv: 'required' },
  questions: [
    { id: 'shift', label: 'Which shift?', type: 'choice', options: ['Day', 'Night'], required: true },
    { id: 'years', label: 'Years of experience', type: 'number', options: [], required: false },
  ],
};
const good = {
  firstName: ' Ali ',
  lastName: 'Raza',
  phone: '0300 1234567',
  cnic: '3520212345671',
  position: 'Sales agent',
  answers: { shift: 'Night', years: '3' },
  consent: true,
};
const problems = (raw: unknown, opts = { fixedPosition: null as string | null, hasCv: true }) => {
  try {
    readSubmission(form, raw, opts);
  } catch (e) {
    if (e instanceof ApplyProblems) return e.details;
    throw e;
  }
  return null;
};

describe('readSubmission', () => {
  it('reads a complete form and stores the CNIC with dashes', () => {
    const s = readSubmission(form, good, { fixedPosition: null, hasCv: true });
    expect(s.firstName).toBe('Ali');
    expect(s.cnic).toBe('35202-1234567-1');
    expect(s.position).toBe('Sales agent');
    expect(s.answers).toEqual([
      { label: 'Which shift?', value: 'Night' },
      { label: 'Years of experience', value: '3' },
    ]);
  });

  it('names every field that needs attention', () => {
    const p = problems({ lastName: 'Raza', phone: 'home', position: 'Chef', answers: { shift: 'Evening', years: 'three' } }, { fixedPosition: null, hasCv: false });
    expect(Object.keys(p ?? {}).sort()).toEqual(['cnic', 'consent', 'cv', 'firstName', 'phone', 'position', 'q_shift', 'q_years']);
  });

  it("uses the link's position and ignores the one sent", () => {
    const s = readSubmission(form, { ...good, position: 'Chef' }, { fixedPosition: 'Team lead', hasCv: true });
    expect(s.position).toBe('Team lead');
  });

  it('drops fields the form does not ask', () => {
    const s = readSubmission(form, { ...good, dateOfBirth: '1990-01-01', address: 'Street 1' }, { fixedPosition: null, hasCv: true });
    expect(s.dateOfBirth).toBeNull();
    expect(s.address1).toBeNull();
  });
});

describe('cleanApplyForm', () => {
  it('gives questions unique ids and refuses a choice with one option', () => {
    const f = cleanApplyForm({
      ...DEFAULT_APPLY_FORM,
      questions: [
        { label: 'Your shift?', type: 'text', required: false },
        { label: 'Your shift?', type: 'text', required: false },
      ],
    });
    expect(f.questions.map((q) => q.id)).toEqual(['your_shift', 'your_shift_2']);
    expect(() => cleanApplyForm({ ...DEFAULT_APPLY_FORM, questions: [{ label: 'Pick', type: 'choice', options: ['One'], required: true }] })).toThrow();
  });

  it('fills what an older save left out', () => {
    const f = normalizeApplyForm({ title: 'Join us', fields: { cv: 'optional' } as never });
    expect(f.title).toBe('Join us');
    expect(f.fields.cv).toBe('optional');
    expect(f.fields.email).toBe(DEFAULT_APPLY_FORM.fields.email);
  });
});
