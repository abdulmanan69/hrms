import { describe, expect, it } from 'vitest';
import { nameKey, planSheetRows, sheetClock, sheetDay } from './attendanceImport.js';
import { DEFAULT_ATTENDANCE, judgeDay, offKindOf, sandwiched, type AttendanceStatus } from './attendance.js';
import { weekendOn } from '../lib/dates.js';

describe('reading the attendance sheet', () => {
  it('dates as the sheet writes them', () => {
    expect(sheetDay('2026-12-02')).toBe('2026-12-02');
    expect(sheetDay('2-Dec-26')).toBe('2026-12-02');
    expect(sheetDay('06 Oct 2023')).toBe('2023-10-06');
    expect(sheetDay('6/10/2023')).toBe('2023-10-06');
    expect(sheetDay('31/02/2024')).toBeNull();
    expect(sheetDay('yesterday')).toBeNull();
  });
  it('clock times, and a date in a time cell is no time', () => {
    expect(sheetClock('19:50')).toBe('19:50');
    expect(sheetClock('7:50:00 PM')).toBe('19:50');
    expect(sheetClock('12:10 AM')).toBe('00:10');
    expect(sheetClock('5:00 am')).toBe('05:00');
    expect(sheetClock('10/7/2023')).toBeNull();
    expect(sheetClock('25:00')).toBeNull();
    expect(sheetClock('')).toBeNull();
  });
  it('the 14 statuses become a status and a detail', () => {
    const one = (status: string) => planSheetRows([{ date: '2026-11-02', id: 'X100', name: 'Agent A', status }]).days[0];
    expect(one('Present')).toMatchObject({ status: 'present', excused: false });
    expect(one('Unpaid Late Arrival')).toMatchObject({ status: 'late', excused: false });
    expect(one('Paid Late Arrival')).toMatchObject({ status: 'late', excused: true });
    expect(one('Paid Early Left')).toMatchObject({ status: 'early_left', excused: true });
    expect(one('Unpaid Early Left')).toMatchObject({ status: 'early_left', excused: false });
    expect(one('Half Shift')).toMatchObject({ status: 'half_day' });
    expect(one('NCNS (Unpaid)')).toMatchObject({ status: 'absent', kind: 'ncns' });
    expect(one('Casual Leave')).toMatchObject({ status: 'leave', leave: 'casual' });
    expect(one('Medical Leave')).toMatchObject({ status: 'leave', leave: 'medical' });
    expect(one('Annual Leave')).toMatchObject({ status: 'leave', leave: 'annual' });
    expect(one('Weekly Off')).toMatchObject({ status: 'off', kind: 'weekly' });
    expect(one('Alternate Off')).toMatchObject({ status: 'off', kind: 'alternate' });
    expect(one('Extra Holiday')).toMatchObject({ status: 'off', kind: 'holiday' });
    expect(one('Office Trip')).toMatchObject({ status: 'off', kind: 'trip' });
  });
  it('keeps times only on days the person came; blank rows are skipped; bad rows are named', () => {
    const r = planSheetRows(
      [
        { date: '2-Nov-26', id: 'X100', name: 'Agent A', shift: '7:50:00 PM', arrival: '8:30:00 PM', departure: '5:00:00 AM', status: 'Unpaid Late Arrival', comment: ' traffic ' },
        { date: '3-Nov-26', id: 'X100', name: 'Agent A', shift: '7:50:00 PM', arrival: '11/4/2026', status: 'NCNS (Unpaid)' },
        {},
        { date: 'soon', id: 'X100', status: 'Present' },
        { date: '4-Nov-26', id: 'X100', status: 'Sleeping' },
        { date: '4-Nov-26', status: 'Present' },
      ],
      2,
    );
    expect(r.days).toHaveLength(2);
    expect(r.days[0]).toMatchObject({ line: 2, day: '2026-11-02', shiftStart: '19:50', arrival: '20:30', departure: '05:00', note: 'traffic' });
    expect(r.days[1]).toMatchObject({ arrival: null, departure: null, kind: 'ncns' });
    expect(r.problems.map((p) => p.line)).toEqual([5, 6, 7]);
  });
  it('names are compared without case, dots or extra spaces', () => {
    expect(nameKey('  Ali  S. Tariq ')).toBe('ali s tariq');
  });
});

describe('score, sandwich and the weekend by date', () => {
  const S = { ...DEFAULT_ATTENDANCE };
  const pk = (local: string) => new Date(local + '+05:00');
  const shift = { start: pk('2026-11-02T19:50:00'), end: pk('2026-11-03T05:00:00'), dialer: true };
  const came = (arrival: string) =>
    judgeDay({ day: '2026-11-02', today: '2026-11-06', facts: null, onLeave: false, offDay: false, expected: true, shift, manual: { status: null, note: null, arrivalAt: pk(arrival), departureAt: pk('2026-11-03T05:00:00') } }, S);

  it('5 under 15 minutes late, 4 from 15 to 20, 0 from 21', () => {
    expect(came('2026-11-02T19:40:00').score).toBe(5);
    expect(came('2026-11-02T20:04:00').score).toBe(5);
    expect(came('2026-11-02T20:05:00').score).toBe(4);
    expect(came('2026-11-02T20:10:00').score).toBe(4);
    expect(came('2026-11-02T20:11:00').score).toBe(0);
  });
  it('no score on a day the person did not come', () => {
    expect(judgeDay({ day: '2026-11-02', today: '2026-11-06', facts: null, onLeave: false, offDay: false, expected: true, shift, manual: null }, S)).toMatchObject({ status: 'absent', score: null });
    expect(judgeDay({ day: '2026-11-02', today: '2026-11-06', facts: null, onLeave: false, offDay: false, expected: true, shift, manual: { status: 'late', note: null } }, S).score).toBe(0);
  });
  it('off days between two absences are sandwiched; ones HR marked are not', () => {
    const d = (status: AttendanceStatus | null, manual = false) => ({ status, manual });
    expect(sandwiched([d('present'), d('absent'), d('off'), d('off'), d('absent'), d('present')])).toEqual([2, 3]);
    expect(sandwiched([d('absent'), d('off'), d('present')])).toEqual([]);
    expect(sandwiched([d('off'), d('absent')])).toEqual([]);
    expect(sandwiched([d('absent'), d('off', true), d('absent')])).toEqual([]);
    expect(sandwiched([d('absent'), d('off'), d('absent'), d('off'), d('absent')])).toEqual([1, 3]);
  });
  it('Saturday was weekend up to a date and is a working day after', () => {
    const leave = { weekendDays: [0], holidays: ['2026-11-09'], weekendHistory: [{ until: '2025-12-31', days: [0, 6] }] };
    expect(weekendOn(leave, '2025-06-07')).toEqual([0, 6]);
    expect(weekendOn(leave, '2026-06-06')).toEqual([0]);
    expect(offKindOf('2025-06-07', leave)).toBe('weekly'); // a Saturday in 2025
    expect(offKindOf('2026-06-06', leave)).toBeNull(); // a Saturday in 2026
    expect(offKindOf('2026-11-09', leave)).toBe('holiday');
  });
});
