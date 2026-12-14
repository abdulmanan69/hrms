import { describe, expect, it } from 'vitest';
import { LEGACY_DESIGNATIONS, STANDARD_STRUCTURE, matchDepartment, wouldLoop } from './orgStructure.js';

describe('standard structure', () => {
  it('has seven departments with unique names and titles', () => {
    expect(STANDARD_STRUCTURE.map((d) => d.name)).toEqual([
      'Operations',
      'Quality Assurance',
      'IT',
      'Administration',
      'Accounts & Finance',
      'MIS',
      'Human Resources',
    ]);
    const titles = STANDARD_STRUCTURE.flatMap((d) => d.designations.map((x) => x.title));
    expect(new Set(titles).size).toBe(titles.length);
    expect(titles).toHaveLength(8 + 5 + 5 + 7 + 5 + 5 + 5);
  });

  it('every designation reports to an earlier one in its own department, and one heads each department', () => {
    for (const dept of STANDARD_STRUCTURE) {
      const seen: string[] = [];
      for (const d of dept.designations) {
        if (d.reportsTo) expect(seen).toContain(d.reportsTo);
        seen.push(d.title);
      }
      expect(dept.designations.filter((d) => !d.reportsTo)).toHaveLength(1);
    }
  });

  it('keeps the listed order in Administration', () => {
    const admin = STANDARD_STRUCTURE.find((d) => d.name === 'Administration')!;
    expect(admin.designations.map((d) => d.title)).toEqual([
      'Admin Manager',
      'Assistant Admin Manager',
      'Admin Supervisor',
      'Admin Executive',
      'Office Assistant',
      'Security Officer',
      'Janitorial Staff',
    ]);
  });
});

describe('starter designations', () => {
  const titles = STANDARD_STRUCTURE.flatMap((d) => d.designations.map((x) => x.title));
  it('each one is replaced by a standard designation and is not one itself', () => {
    for (const [old, next] of Object.entries(LEGACY_DESIGNATIONS)) {
      expect(titles).toContain(next);
      expect(titles).not.toContain(old);
    }
  });
});

describe('matchDepartment', () => {
  const qa = STANDARD_STRUCTURE[1];
  it('prefers the exact name over an older one', () => {
    const rows = [{ name: 'Quality' }, { name: 'quality assurance' }];
    expect(matchDepartment(qa, rows)).toBe(rows[1]);
  });
  it('finds an older name', () => {
    const rows = [{ name: 'Sales' }, { name: 'Quality' }];
    expect(matchDepartment(qa, rows)).toBe(rows[1]);
  });
  it('finds nothing for an unrelated list', () => {
    expect(matchDepartment(qa, [{ name: 'Sales' }])).toBeUndefined();
  });
});

describe('wouldLoop', () => {
  const parentOf = new Map<number, number | null>([
    [1, null],
    [2, 1],
    [3, 2],
  ]);
  it('refuses a designation reporting to itself or to one below it', () => {
    expect(wouldLoop(1, 1, parentOf)).toBe(true);
    expect(wouldLoop(1, 3, parentOf)).toBe(true);
  });
  it('allows a normal move', () => {
    expect(wouldLoop(3, 1, parentOf)).toBe(false);
  });
});
