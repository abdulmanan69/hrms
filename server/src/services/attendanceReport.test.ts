import { describe, expect, it } from 'vitest';
import { columnOf, dayEnd, labelOf, rangeGroups, rangeSummary, unpaidDays, type ReportDay } from './attendanceReport.js';

const day = (over: Partial<ReportDay> = {}): ReportDay => ({
  day: '2026-12-30',
  status: 'present',
  excused: false,
  kind: null,
  leaveType: null,
  holidayName: null,
  arrivalAt: null,
  firstAt: null,
  score: null,
  ...over,
});
const person = (sipId: string, name: string, designation: string | null = 'CSR') => ({ sipId, name, department: 'Operations', designation });

describe('report columns', () => {
  it('splits late arrivals and early leavings into paid and unpaid', () => {
    expect(columnOf(day({ status: 'late' }))).toBe('lateUnpaid');
    expect(columnOf(day({ status: 'late', excused: true }))).toBe('latePaid');
    expect(columnOf(day({ status: 'early_left' }))).toBe('earlyUnpaid');
    expect(columnOf(day({ status: 'early_left', excused: true }))).toBe('earlyPaid');
    expect(columnOf(day({ status: 'half_day' }))).toBe('halfShift');
    expect(columnOf(day({ status: 'working' }))).toBe('present');
    expect(columnOf(day({ status: null }))).toBeNull();
  });
  it('uses the words of the workbook', () => {
    expect(labelOf(day({ status: 'absent' }))).toBe('NCNS (unpaid)');
    expect(labelOf(day({ status: 'absent', kind: 'informed' }))).toBe('Informed absence (unpaid)');
    expect(labelOf(day({ status: 'leave', leaveType: 'Casual Leave' }))).toBe('Casual Leave');
    expect(labelOf(day({ status: 'leave' }))).toBe('Leave');
    expect(labelOf(day({ status: 'off' }))).toBe('Weekly off');
    expect(labelOf(day({ status: 'off', kind: 'holiday', holidayName: 'Eid' }))).toBe('Eid');
    expect(labelOf(day({ status: 'late' }))).toBe('Unpaid late arrival');
  });
  it('adds unpaid days as the workbook does', () => {
    // 5 absences, 6 half shifts, 8 unpaid late arrivals
    expect(unpaidDays({ absent: 5, halfShift: 6, lateUnpaid: 8, earlyUnpaid: 0 })).toBe(10);
    // 2 absences, 3 half shifts, 4 late, 1 early
    expect(unpaidDays({ absent: 2, halfShift: 3, lateUnpaid: 4, earlyUnpaid: 1 })).toBe(4.75);
  });
});

describe('day end report', () => {
  const rows = [
    { person: person('1', 'Zed'), day: day({ arrivalAt: '2026-12-30T14:54:00.000Z' }) },
    { person: person('2', 'Amy'), day: day({ firstAt: '2026-12-30T14:37:00.000Z' }) },
    { person: person('3', 'Bob', 'Closer'), day: day({ status: 'late', arrivalAt: '2026-12-30T15:11:00.000Z' }) },
    { person: person('4', 'Cat', 'Closer'), day: day({ status: 'absent' }) },
    { person: person('5', 'Dan'), day: day({ status: 'half_day', arrivalAt: '2026-12-30T18:20:00.000Z' }) },
    { person: person('6', 'Eve', null), day: day({ status: 'off' }) },
    { person: person('7', 'Fay'), day: day({ status: null }) },
  ];
  const r = dayEnd(rows);
  it('counts every status and leaves unmarked people out', () => {
    expect(r.totals).toMatchObject({ present: 2, lateUnpaid: 1, absent: 1, halfShift: 1, off: 1 });
    expect(r.unmarked).toBe(1);
    expect(r.attended).toBe(4);
    expect(r.away).toBe(1);
    expect(r.lateOrEarly).toBe(1);
  });
  it('counts per designation', () => {
    expect(r.byDesignation.map((d) => d.designation)).toEqual(['Closer', 'CSR', 'No designation']);
    expect(r.byDesignation[0].counts).toMatchObject({ lateUnpaid: 1, absent: 1 });
    expect(r.byDesignation[1].counts).toMatchObject({ present: 2, halfShift: 1 });
  });
  it('lists who was not simply present, off days aside', () => {
    expect(r.exceptions.map((p) => [p.name, p.label])).toEqual([
      ['Bob', 'Unpaid late arrival'],
      ['Dan', 'Half shift'],
      ['Cat', 'NCNS (unpaid)'],
    ]);
  });
  it('lists who came in, earliest first', () => {
    expect(r.arrivals.map((p) => p.name)).toEqual(['Amy', 'Zed', 'Bob', 'Dan']);
  });
});

describe('range summary', () => {
  it('counts a person over the range, leave by kind, and the unpaid days', () => {
    const days = new Map([
      [
        '1',
        [
          day({ day: '2026-11-30', status: 'absent' }), // before joining
          day({ day: '2026-12-01', score: 5 }),
          day({ day: '2026-12-02', status: 'late', score: 0 }),
          day({ day: '2026-12-03', status: 'late', excused: true, score: 4 }),
          day({ day: '2026-12-04', status: 'half_day' }),
          day({ day: '2026-12-05', status: 'absent' }),
          day({ day: '2026-12-06', status: 'off' }),
          day({ day: '2026-12-07', status: 'leave', leaveType: 'Casual Leave' }),
          day({ day: '2026-12-08', status: 'leave' }),
          day({ day: '2026-12-09', status: null }),
        ],
      ],
    ]);
    const r = rangeSummary([{ ...person('1', 'Zed'), dateOfJoining: '2026-12-01' }, { ...person('2', 'Amy'), dateOfJoining: '2026-01-01' }], days);
    expect(r.rows[0].counts).toEqual({ present: 1, latePaid: 1, lateUnpaid: 1, earlyPaid: 0, earlyUnpaid: 0, halfShift: 1, absent: 1, leave: 2, off: 1 });
    expect(r.rows[0].leaveByType).toEqual({ 'Casual Leave': 1, Leave: 1 });
    expect(r.rows[0].unpaidDays).toBe(1.75);
    expect(r.rows[0].score).toBe(3);
    expect(r.rows[0]).not.toHaveProperty('dateOfJoining');
    expect(r.rows[1].unpaidDays).toBe(0);
    expect(r.rows[1].score).toBeNull();
    expect(r.leaveTypes).toEqual(['Casual Leave', 'Leave']);
    expect(r.unpaidDays).toBe(1.75);
  });
});

describe('the range by date, department and role', () => {
  const people = [
    { ...person('W1', 'Asad'), dateOfJoining: '2026-12-01' },
    { ...person('W2', 'Bina', 'Team Lead'), dateOfJoining: '2026-12-02' },
    { sipId: 'W3', name: 'Chand', department: null, designation: null, dateOfJoining: '2026-11-01' },
  ];
  const days = new Map([
    ['W1', [day({ day: '2026-12-01', status: 'absent' }), day({ day: '2026-12-02', status: 'late' })]],
    ['W2', [day({ day: '2026-12-01', status: 'present' }), day({ day: '2026-12-02', status: 'half_day' })]],
    ['W3', [day({ day: '2026-12-01', status: 'leave' }), day({ day: '2026-12-02', status: null })]],
  ]);
  const r = rangeGroups(people, days);

  it('gives a row a date, without the days before someone joined', () => {
    expect(r.byDate.map((d) => d.key)).toEqual(['2026-12-01', '2026-12-02']);
    // Bina joined on the 2nd: her 1st is not counted
    expect(r.byDate[0]).toMatchObject({ people: 2, counts: { absent: 1, leave: 1, present: 0 }, unpaidDays: 1 });
    expect(r.byDate[1]).toMatchObject({ people: 3, counts: { lateUnpaid: 1, halfShift: 1 }, unpaidDays: 0.75 });
  });
  it('gives a row a department and a row a designation', () => {
    expect(r.byDepartment.map((d) => [d.key, d.people])).toEqual([['No department', 1], ['Operations', 2]]);
    expect(r.byDepartment[1].counts).toMatchObject({ absent: 1, lateUnpaid: 1, halfShift: 1 });
    expect(r.byDesignation.map((d) => d.key)).toEqual(['CSR', 'No designation', 'Team Lead']);
    expect(r.byDesignation[2]).toMatchObject({ people: 1, counts: { halfShift: 1 }, unpaidDays: 0.5 });
  });
});
