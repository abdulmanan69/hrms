import { describe, expect, it } from 'vitest';
import { DEFAULT_LISTS, LIST_MAX_ITEMS, LIST_NAMES, cleanList, cleanListValue, cleanLists, listHas } from './lists.js';
import { DEFAULT_SETTINGS } from './settings.js';

describe('pick lists', () => {
  it('trims values, collapses spaces and drops blanks', () => {
    expect(cleanList(['  Indeed ', '', '   ', 'Job   fair'])).toEqual(['Indeed', 'Job fair']);
  });

  it('drops repeats ignoring case, keeping the first and the order', () => {
    expect(cleanList(['LinkedIn', 'Referral', 'linkedin', ' REFERRAL ', 'Walk-in'])).toEqual(['LinkedIn', 'Referral', 'Walk-in']);
  });

  it('refuses values over 80 characters', () => {
    expect(cleanList(['x'.repeat(80)])).toHaveLength(1);
    expect(() => cleanList(['x'.repeat(81)])).toThrow(/80 characters/);
  });

  it('refuses more than 200 values, counted after dedupe', () => {
    const many = Array.from({ length: LIST_MAX_ITEMS }, (_, i) => `Value ${i}`);
    expect(cleanList([...many, 'value 0'])).toHaveLength(LIST_MAX_ITEMS);
    expect(() => cleanList([...many, 'One more'])).toThrow(/at most 200/);
  });

  it('refuses non-text values and non-arrays', () => {
    expect(() => cleanList([42])).toThrow();
    expect(() => cleanList('Indeed')).toThrow();
  });

  it('accepts only known list names', () => {
    expect(cleanLists({ banks: ['Meezan Bank', 'meezan bank'] })).toEqual({ banks: ['Meezan Bank'] });
    expect(() => cleanLists({ colours: ['Red'] })).toThrow(/Unknown list/);
    expect(() => cleanLists(['banks'])).toThrow();
  });

  it('cleans one value and matches it ignoring case', () => {
    expect(cleanListValue('  Field   visit ')).toBe('Field visit');
    expect(() => cleanListValue('   ')).toThrow(/empty/);
    expect(listHas(['Field visit'], ' field VISIT')).toBe(true);
    expect(listHas(['Field visit'], 'Training')).toBe(false);
  });

  it('ships clean defaults for every list, held in the company settings', () => {
    for (const name of LIST_NAMES) expect(cleanList(DEFAULT_LISTS[name])).toEqual(DEFAULT_LISTS[name]);
    expect(DEFAULT_SETTINGS.lists).toEqual(DEFAULT_LISTS);
  });
});
