import { describe, expect, it } from 'vitest';
import { DEFAULT_ATTENDANCE, clockInstant, departureInstant, dueAt, isOffDay, judgeDay, kindFor, mergeFacts, shiftDayOf, shiftWindow, zonedInstant, type AttendanceSettings, type DayInput } from './attendance.js';

const S: AttendanceSettings = { ...DEFAULT_ATTENDANCE };
const pk = (local: string) => new Date(local + '+05:00');
const base: Omit<DayInput, 'facts'> = { day: '2026-11-02', today: '2026-11-06', manual: null, onLeave: false, offDay: false, expected: true };
const facts = (first: string, last: string, calls = 40) => ({ firstAt: pk(first), lastAt: pk(last), calls, talkSec: calls * 60 });

describe('shift days', () => {
  it('a 20:00 → 05:00 night shift is one day, dated the evening it began', () => {
    expect(shiftDayOf(pk('2026-11-02T20:00:00'), S)).toBe('2026-11-02');
    expect(shiftDayOf(pk('2026-11-03T05:00:00'), S)).toBe('2026-11-02');
  });
  it('the boundary is 12:00 Karachi time', () => {
    expect(shiftDayOf(pk('2026-11-03T11:59:00'), S)).toBe('2026-11-02');
    expect(shiftDayOf(pk('2026-11-03T12:00:00'), S)).toBe('2026-11-03');
  });
  it('local wall time to an instant', () => {
    expect(zonedInstant('2026-11-02', '20:00', 'Asia/Karachi').toISOString()).toBe('2026-11-02T15:00:00.000Z');
  });
  it('a shift start after midnight falls on the next calendar date', () => {
    expect(dueAt('2026-11-02', { ...S, shiftStart: '01:00' })!.toISOString()).toBe('2026-11-02T20:00:00.000Z');
    expect(dueAt('2026-11-02', { ...S, shiftStart: '19:00' })!.toISOString()).toBe('2026-11-02T14:00:00.000Z');
    expect(dueAt('2026-11-02', S)).toBeNull();
  });
});

describe('judging a day', () => {
  it('a full shift is present; lateness is not judged without a shift start', () => {
    expect(judgeDay({ ...base, facts: facts('2026-11-02T21:30:00', '2026-11-03T05:00:00') }, S).status).toBe('present');
  });
  it('late after the grace, with the minutes', () => {
    const s = { ...S, shiftStart: '20:00' };
    expect(judgeDay({ ...base, facts: facts('2026-11-02T20:10:00', '2026-11-03T05:00:00') }, s).status).toBe('present');
    const r = judgeDay({ ...base, facts: facts('2026-11-02T20:40:00', '2026-11-03T05:00:00') }, s);
    expect(r).toMatchObject({ status: 'late', lateMinutes: 40 });
  });
  it('first to last call under 4 hours is a half day', () => {
    expect(judgeDay({ ...base, facts: facts('2026-11-02T20:00:00', '2026-11-02T23:30:00') }, S).status).toBe('half_day');
  });
  it('no calls: leave, then off day, then absent only when expected', () => {
    expect(judgeDay({ ...base, facts: null, onLeave: true }, S).status).toBe('leave');
    expect(judgeDay({ ...base, facts: null, offDay: true }, S).status).toBe('off');
    expect(judgeDay({ ...base, facts: null }, S).status).toBe('absent');
    expect(judgeDay({ ...base, facts: null, expected: false }, S).status).toBeNull();
  });
  it('today is never judged; the future is empty', () => {
    expect(judgeDay({ ...base, day: '2026-11-06', facts: facts('2026-11-06T20:00:00', '2026-11-06T21:00:00') }, S).status).toBe('working');
    expect(judgeDay({ ...base, day: '2026-11-06', facts: null }, S).status).toBeNull();
    expect(judgeDay({ ...base, day: '2026-11-07', facts: null }, S).status).toBeNull();
  });
  it('a day HR set by hand wins', () => {
    expect(judgeDay({ ...base, facts: null, manual: { status: 'present', note: 'field visit' } }, S)).toMatchObject({ status: 'present', manual: true });
  });
});

describe('helpers', () => {
  it('merges two accounts on one day', () => {
    const m = mergeFacts([facts('2026-11-02T21:00:00', '2026-11-03T01:00:00', 10), facts('2026-11-02T20:30:00', '2026-11-03T04:00:00', 5)])!;
    expect(m.firstAt!.toISOString()).toBe(pk('2026-11-02T20:30:00').toISOString());
    expect(m.lastAt!.toISOString()).toBe(pk('2026-11-03T04:00:00').toISOString());
    expect(m.calls).toBe(15);
  });
  it('weekends and holidays from the Leave settings', () => {
    const leave = { weekendDays: [0, 6], holidays: ['2026-11-09'] };
    expect(isOffDay('2026-11-07', leave)).toBe(true); // Saturday
    expect(isOffDay('2026-11-09', leave)).toBe(true);
    expect(isOffDay('2026-11-10', leave)).toBe(false);
  });
});

describe('shifts and typed times', () => {
  const night = { start: '19:50', end: '05:00' };
  const win = (day: string, sh = night) => shiftWindow(day, sh, S)!;
  const at = (day: string, time: string, sh = night) => clockInstant(day, time, win(day, sh).start, S);
  const typed = (arrival: string | null, departure: string | null, more: Partial<NonNullable<DayInput['manual']>> = {}) => {
    const a = arrival ? at(base.day, arrival) : null;
    return { status: null, note: null, arrivalAt: a, departureAt: departure ? departureInstant(base.day, departure, a, win(base.day).end, S) : null, ...more };
  };

  it('a night shift ends on the next date; a day shift ends the same date', () => {
    expect(win('2026-11-02').start!.toISOString()).toBe(pk('2026-11-02T19:50:00').toISOString());
    expect(win('2026-11-02').end!.toISOString()).toBe(pk('2026-11-03T05:00:00').toISOString());
    const dayShift = win('2026-11-02', { start: '08:00', end: '16:00' });
    expect(dayShift.end!.toISOString()).toBe(pk('2026-11-02T16:00:00').toISOString());
    expect(dayShift.dialer).toBe(false);
  });
  it('a time after midnight belongs to the night that began the evening before', () => {
    expect(at('2026-11-02', '00:30').toISOString()).toBe(pk('2026-11-03T00:30:00').toISOString());
    expect(at('2026-11-02', '19:40').toISOString()).toBe(pk('2026-11-02T19:40:00').toISOString());
    expect(at('2026-11-02', '07:55', { start: '08:00', end: '16:00' }).toISOString()).toBe(pk('2026-11-02T07:55:00').toISOString());
    // with no shift the day boundary decides
    expect(clockInstant('2026-11-02', '04:00', null, S).toISOString()).toBe(pk('2026-11-03T04:00:00').toISOString());
  });
  it('20 minutes late is present, 21 is late', () => {
    const j = (arrival: string) => judgeDay({ ...base, facts: null, manual: typed(arrival, '05:00'), shift: win(base.day) }, S);
    expect(j('20:10')).toMatchObject({ status: 'present', lateMinutes: 20, manual: true });
    expect(j('20:11')).toMatchObject({ status: 'late', lateMinutes: 21 });
    expect(j('19:30')).toMatchObject({ status: 'present', lateMinutes: null });
  });
  it('an arrival after midnight is hours late, not early', () => {
    expect(judgeDay({ ...base, facts: null, manual: typed('00:30', null), shift: win(base.day) }, S)).toMatchObject({ status: 'late', lateMinutes: 280 });
  });
  it('leaving well before the shift end is left early; a short stay is a half day', () => {
    expect(judgeDay({ ...base, facts: null, manual: typed('19:50', '04:00'), shift: win(base.day) }, S)).toMatchObject({ status: 'early_left', earlyMinutes: 60 });
    expect(judgeDay({ ...base, facts: null, manual: typed('19:50', '04:40'), shift: win(base.day) }, S).status).toBe('present');
    expect(judgeDay({ ...base, facts: null, manual: typed('19:50', '23:00'), shift: win(base.day) }, S).status).toBe('half_day');
  });
  it('typed times replace the dialer; a last call is never read as leaving early', () => {
    const f = facts('2026-11-02T20:40:00', '2026-11-03T02:00:00');
    expect(judgeDay({ ...base, facts: f, shift: win(base.day) }, S)).toMatchObject({ status: 'late', lateMinutes: 50, manual: false });
    expect(judgeDay({ ...base, facts: f, manual: typed('19:55', null), shift: win(base.day) }, S).status).toBe('present');
  });
  it('excused only means something on a late arrival or early leaving', () => {
    expect(judgeDay({ ...base, facts: null, manual: typed('21:00', '05:00', { excused: true }), shift: win(base.day) }, S)).toMatchObject({ status: 'late', excused: true });
    expect(judgeDay({ ...base, facts: null, manual: typed('19:50', '05:00', { excused: true }), shift: win(base.day) }, S)).toMatchObject({ status: 'present', excused: false });
    expect(judgeDay({ ...base, facts: null, manual: { status: 'early_left', note: null, excused: true } }, S)).toMatchObject({ status: 'early_left', excused: true });
  });
  it('today is judged once the departure is typed', () => {
    const t = { ...base, day: '2026-11-06', facts: null };
    const a = at('2026-11-06', '21:00');
    expect(judgeDay({ ...t, manual: { status: null, note: null, arrivalAt: a, departureAt: null }, shift: win('2026-11-06') }, S).status).toBe('working');
    expect(judgeDay({ ...t, manual: { status: null, note: null, arrivalAt: a, departureAt: departureInstant('2026-11-06', '05:00', a, null, S) }, shift: win('2026-11-06') }, S).status).toBe('late');
  });
  it('a first call is not measured against a shift that begins before the dialer day', () => {
    const sh = { start: '08:00', end: '16:00' };
    expect(judgeDay({ ...base, facts: facts('2026-11-02T20:40:00', '2026-11-03T05:00:00'), shift: win(base.day, sh) }, S)).toMatchObject({ status: 'present', lateMinutes: null });
  });
  it('a kind is kept only where it fits', () => {
    expect(kindFor('off', 'holiday')).toBe('holiday');
    expect(kindFor('absent', 'ncns')).toBe('ncns');
    expect(kindFor('absent', 'holiday')).toBeNull();
    expect(kindFor('present', 'weekly')).toBeNull();
  });
});
