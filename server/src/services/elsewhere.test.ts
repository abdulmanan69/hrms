import { describe, expect, it } from 'vitest';
import { cnicKey, elsewhereLine, matchedOn, phoneKey, type ElsewhereRecord } from './elsewhere.js';

describe('on record at another company', () => {
  it('reads a CNIC with or without dashes', () => {
    expect(cnicKey('35202-1234567-1')).toBe('3520212345671');
    expect(cnicKey('3520212345671')).toBe('3520212345671');
    expect(cnicKey('35202-12345')).toBeNull();
    expect(cnicKey(null)).toBeNull();
  });

  it('treats the same phone written three ways as one number', () => {
    expect(phoneKey('0300 1234567')).toBe('3001234567');
    expect(phoneKey('+92 300 1234567')).toBe('3001234567');
    expect(phoneKey('923001234567')).toBe('3001234567');
    expect(phoneKey('12345')).toBeNull();
  });

  it('says what matched', () => {
    const rec = { cnic: '35202-1234567-1', phone: '+92 300 1234567', altPhone: null };
    expect(matchedOn({ cnic: '3520212345671', phones: ['0300-1234567'] }, rec)).toEqual(['CNIC', 'phone']);
    expect(matchedOn({ cnic: null, phones: [null, '03001234567'] }, rec)).toEqual(['phone']);
    expect(matchedOn({ cnic: '35202-7654321-1', phones: ['0321 7654321'] }, rec)).toEqual([]);
    expect(matchedOn({ phones: ['0333 1112223'] }, { cnic: null, phone: null, altPhone: '0333-1112223' })).toEqual(['phone']);
  });

  it('writes the alert line', () => {
    const base: ElsewhereRecord = {
      company: 'Zentro',
      name: 'Ali Khan',
      sipId: 'ETC0959',
      status: 'active',
      employmentStatus: 'permanent',
      designation: 'Sales Agent',
      dateOfJoining: '2024-01-05',
      leftOn: null,
      leftReason: null,
      matchedOn: ['CNIC'],
    };
    expect(elsewhereLine(base)).toBe('active at Zentro, joined 2024-01-05');
    expect(elsewhereLine({ ...base, status: 'inactive', leftOn: '2025-03-03', leftReason: 'Absconded' })).toBe('left Zentro on 2025-03-03 (Absconded), joined 2024-01-05');
  });
});
