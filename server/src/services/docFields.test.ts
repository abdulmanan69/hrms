import { describe, expect, it } from 'vitest';
import { cnicIn, datesIn, emailIn, fieldsFrom, mergeFields, phoneIn, splitName } from './docFields.js';

const TODAY = '2026-12-22';

// as the reader gives a photographed card: labels in a row, values under them
const CARD = `PAKISTAN
National Identity Card
Name
Sample Person Khan
Father Name
Example Father Khan
Gender             Country of Stay
M                  Pakistan
Identity Number                   Date of Birth
35202-1234567-1                   14.03.1996
Date of Issue                     Date of Expiry
02.05.2021                        02.05.2031`;

const RESUME = `Sample Person Khan
House 12, Street 4, Johar Town, Lahore, Pakistan
Phone: +92 300 1234567 | Email: Sample.Person@Example.com
CNIC: 35202-1234567-1 Date of Birth: 14 March 1996

Experience
Customer Support Agent, Example BPO, Lahore (Jan 2021 - Dec 2024)`;

describe('the pieces', () => {
  it('reads a CNIC with or without dashes', () => {
    expect(cnicIn('No 35202-1234567-1.')).toBe('35202-1234567-1');
    expect(cnicIn('3520212345671')).toBe('35202-1234567-1');
    expect(cnicIn('35202 1234567 1')).toBe('35202-1234567-1');
    expect(cnicIn('phone 03001234567')).toBeUndefined();
    expect(cnicIn('352021234567123')).toBeUndefined();
  });
  it('reads a mobile number however it is written', () => {
    expect(phoneIn('+92 300 1234567')).toBe('03001234567');
    expect(phoneIn('0300-1234567')).toBe('03001234567');
    expect(phoneIn('923001234567')).toBe('03001234567');
    expect(phoneIn('CNIC 35202-1234567-1')).toBeUndefined();
  });
  it('reads dates day first', () => {
    expect(datesIn('14.03.1996 and 02/05/2021, 3-1-2000')).toEqual(['1996-03-14', '2021-05-02', '2000-01-03']);
    expect(datesIn('14 March 1996; March 5, 2001; 2020-02-29')).toEqual(['1996-03-14', '2001-03-05', '2020-02-29']);
    expect(datesIn('14.03, 1996')).toEqual(['1996-03-14']);
    expect(datesIn('31.02.1996, 12.13.1996')).toEqual([]);
  });
  it('reads an email and a name', () => {
    expect(emailIn('mail me: A.B@Mail.Example.com.')).toBe('a.b@mail.example.com');
    expect(splitName('SAMPLE PERSON KHAN')).toEqual({ firstName: 'Sample', lastName: 'Person Khan' });
    expect(splitName('Customer Support Agent, Example BPO')).toBeUndefined();
    expect(splitName('Khan')).toBeUndefined();
  });
});

describe('an identity card', () => {
  it('gives the name, number, birth and gender', () => {
    expect(fieldsFrom(CARD, 'cnic', TODAY)).toEqual({ cnic: '35202-1234567-1', dateOfBirth: '1996-03-14', gender: 'male', firstName: 'Sample', lastName: 'Person Khan' });
  });
  it('takes the name, not the father name', () => {
    expect(fieldsFrom(CARD.replace('Name\nSample Person Khan\n', ''), 'cnic', TODAY).firstName).toBeUndefined();
  });
  it('gives what it can from a badly read card', () => {
    const bad = 'PAKISTN\nNationa) Identity Card\nSample Person Khan\n35202-1234567-1  14.03, 1996\n02.05.2021 02.05.2031';
    expect(fieldsFrom(bad, 'cnic', TODAY)).toEqual({ cnic: '35202-1234567-1', dateOfBirth: '1996-03-14' });
  });
  it('does not take the issue date as the birth of a card without one', () => {
    expect(fieldsFrom('Identity Number\n35202-1234567-1\nDate of Issue\n02.05.2021', 'cnic', TODAY).dateOfBirth).toBeUndefined();
  });
  it('is recognised among other documents', () => {
    expect(fieldsFrom(CARD, 'other', TODAY).gender).toBe('male');
  });
});

describe('an Urdu identity card', () => {
  // the back of an Urdu card as the reader gives it: the number comes back to front
  const BACK = 'شناختی نمبر 1.-1234567-35202 خاندان نمبر: 94Z7Y4\n      مکان نمبر 23 سٹریٹ 10,لاہور\n\n    تاریخ اجراء 19/05/2022 تاریخ تنسیخ 19/05/2032';
  it('gives the number from a line read right to left', () => {
    expect(cnicIn('1.-1234567-35202')).toBe('35202-1234567-1');
    expect(cnicIn('1-1234567-35202')).toBe('35202-1234567-1');
    expect(fieldsFrom(BACK, 'cnic', TODAY)).toEqual({ cnic: '35202-1234567-1' });
    expect(fieldsFrom(BACK, 'other', TODAY)).toEqual({ cnic: '35202-1234567-1' });
  });
  it('reads Urdu digits', () => {
    expect(cnicIn('۳۵۲۰۲-۱۲۳۴۵۶۷-۱')).toBe('35202-1234567-1');
    expect(fieldsFrom('شناختی نمبر ۳۵۲۰۲-۱۲۳۴۵۶۷-۱\nتاریخ پیدائش ۱۴.۰۳.۱۹۹۶', 'cnic', TODAY)).toEqual({ cnic: '35202-1234567-1', dateOfBirth: '1996-03-14' });
  });
});

describe('a file under the wrong heading', () => {
  it('reads a resume filed as a CNIC as a resume', () => {
    expect(fieldsFrom(RESUME, 'cnic', TODAY).email).toBe('sample.person@example.com');
  });
});

describe('a resume', () => {
  it('gives the name and how to reach the person', () => {
    expect(fieldsFrom(RESUME, 'resume', TODAY)).toEqual({
      email: 'sample.person@example.com',
      phone: '03001234567',
      cnic: '35202-1234567-1',
      dateOfBirth: '1996-03-14',
      firstName: 'Sample',
      lastName: 'Person Khan',
    });
  });
  it('skips a heading and takes no date that is not the birth', () => {
    const f = fieldsFrom('CURRICULUM VITAE\nSample Khan\nWorked from 01.02.2015 to 01.03.2018', 'resume', TODAY);
    expect(f).toEqual({ firstName: 'Sample', lastName: 'Khan' });
  });
});

describe('several documents', () => {
  it('lets the card decide who the person is and the resume how to reach them', () => {
    const merged = mergeFields([
      { kind: 'resume', label: 'cv.pdf', fields: { firstName: 'Sam', lastName: 'Khan', email: 's@example.com', cnic: '11111-1111111-1' } },
      { kind: 'cnic', label: 'CNIC front', fields: { firstName: 'Sample', lastName: 'Person Khan', cnic: '35202-1234567-1' } },
    ]);
    expect(merged).toEqual({
      firstName: { value: 'Sample', from: 'CNIC front' },
      lastName: { value: 'Person Khan', from: 'CNIC front' },
      cnic: { value: '35202-1234567-1', from: 'CNIC front' },
      email: { value: 's@example.com', from: 'cv.pdf' },
    });
  });
});
