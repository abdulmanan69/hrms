import { describe, expect, it } from 'vitest';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import * as schema from '../db/schema.js';
import { COMPANY_TABLES } from './companyDelete.js';

const tables = Object.values(schema)
  .filter((t): t is PgTable => t instanceof PgTable)
  .map((t) => getTableConfig(t));
const scoped = tables.filter((t) => t.columns.some((c) => c.name === 'company_id'));

describe('deleting a company', () => {
  it('covers every table that belongs to a company', () => {
    expect([...COMPANY_TABLES].sort()).toEqual(scoped.map((t) => t.name).sort());
  });

  it('empties a table before the tables it points to', () => {
    const at = new Map<string, number>(COMPANY_TABLES.map((n, i) => [n, i]));
    for (const t of scoped) {
      for (const fk of t.foreignKeys) {
        const target = getTableConfig(fk.reference().foreignTable).name;
        if (target === t.name || target === 'companies') continue;
        // sign-ins and staff records point at each other; the link from the sign-in is cut first
        if (t.name === 'users' && target === 'employees') continue;
        expect(at.get(t.name)!, `${t.name} points to ${target}`).toBeLessThan(at.get(target)!);
      }
    }
  });
});
