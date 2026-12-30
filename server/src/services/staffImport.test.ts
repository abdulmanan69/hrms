import { describe, expect, it } from 'vitest';
import { departmentFor, parseAmount, parseDay, planRows } from './staffImport.js';

const TODAY = '2026-12-30';
const ok = { sipId: 'WTI1001', name: 'Test Person', department: 'Operations', role: 'CSR', dateOfJoining: '2-Dec-25', cnic: '12345-1234567-1', trainingStart: '25-Nov-25', status: 'Active', gender: 'Male', petrolAmount: '0', salaryAmount: '50000' };

describe('parseDay', () => {
  it('reads the sheet format and ISO', () => {
    expect(parseDay('2-Dec-26')).toBe('2026-12-02');
    expect(parseDay('16-Dec-2026')).toBe('2026-12-16');
    expect(parseDay('2026-12-02')).toBe('2026-12-02');
    expect(parseDay('02/12/2026')).toBe('2026-12-02');
  });
  it('refuses what is not a date', () => {
    expect(parseDay('31-Feb-26')).toBeNull();
    expect(parseDay('NA')).toBeNull();
  });
});

describe('parseAmount', () => {
  it('reads amounts with commas and treats a dash as none', () => {
    expect(parseAmount('75,000')).toBe(75000);
    expect(parseAmount('-')).toBe(0);
    expect(parseAmount('abc')).toBeNull();
  });
});

describe('planRows', () => {
  it('accepts a complete row', () => {
    const [p] = planRows([ok], TODAY);
    expect(p.problems).toEqual([]);
    expect(p).toMatchObject({ sipId: 'WTI1001', firstName: 'Test', lastName: 'Person', dateOfJoining: '2025-12-02', status: 'active', salary: 50000 });
  });
  it('uses the training date when there is no joining date, and lets HR give a SIP ID', () => {
    const [p] = planRows([{ ...ok, sipId: '-', dateOfJoining: '-' }], TODAY);
    expect(p.problems).toEqual([]);
    expect(p.sipId).toBeNull();
    expect(p.dateOfJoining).toBe('2025-11-25');
    expect(p.notes.length).toBe(2);
  });
  it('reports a SIP ID or CNIC that is in the file twice', () => {
    const plan = planRows([ok, { ...ok, name: 'Other Person' }], TODAY);
    expect(plan[0].problems).toEqual([]);
    expect(plan[1].problems.length).toBe(2);
    expect(plan[1].problems[0]).toContain('row 1');
  });
  it('needs a last working day for someone who left, not after today', () => {
    expect(planRows([{ ...ok, status: 'Resigned' }], TODAY)[0].problems[0]).toContain('last working day');
    expect(planRows([{ ...ok, status: 'Terminated', lastWorkingDay: '2-Jan-27' }], TODAY)[0].problems[0]).toContain('after today');
    expect(planRows([{ ...ok, status: 'Resigned', lastWorkingDay: '16-Dec-26' }], TODAY)[0]).toMatchObject({ problems: [], status: 'resigned', lastWorkingDay: '2026-12-16' });
  });
  it('reports a one-word name, a bad CNIC and an unknown status', () => {
    const [p] = planRows([{ ...ok, name: 'Single', cnic: '123', status: 'On hold' }], TODAY);
    expect(p.problems.length).toBe(3);
  });
});

describe('departmentFor', () => {
  it('finds a department by its own or an older name', () => {
    const list = [{ name: 'Administration' }, { name: 'Quality Assurance' }, { name: 'Operations' }];
    expect(departmentFor('Admin', list)?.name).toBe('Administration');
    expect(departmentFor('quality', list)?.name).toBe('Quality Assurance');
    expect(departmentFor('Security', list)).toBeUndefined();
  });
});
