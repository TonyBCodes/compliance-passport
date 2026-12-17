/**
 * grants.test.ts — checks the exact table rights the API roles end up with.
 *
 * WHY
 *   Row-level security decides WHICH rows a person may touch; table rights
 *   decide which ACTIONS are possible at all. Supabase gives every new table
 *   full rights by default (copied in supabase-shim.sql), so this test lists
 *   the rights we intend and fails on anything extra, such as TRUNCATE
 *   (which ignores row-level security) or updating server-only columns.
 *
 *   The same query can be run on the live database to confirm it matches.
 */
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/** The rights the signed-in role should have, table by table. */
const EXPECTED_AUTHENTICATED: Record<string, string> = {
  audit_log: 'SELECT',
  companies: 'SELECT,UPDATE',
  company_members: 'DELETE,SELECT', // + UPDATE of role only (checked below)
  company_invites: 'DELETE,INSERT,SELECT',
  company_rule_packs: 'DELETE,INSERT,SELECT,UPDATE',
  credentials: 'DELETE,INSERT,SELECT,UPDATE',
  document_access_log: 'SELECT',
  document_extractions: 'SELECT',
  documents: 'SELECT',
  evaluation_results: 'INSERT,SELECT',
  notification_contacts: 'DELETE,INSERT,SELECT,UPDATE',
  reminder_deliveries: 'SELECT',
  rule_pack_versions: 'SELECT',
  subject_invites: 'DELETE,INSERT,SELECT',
  subject_events: 'DELETE,INSERT,SELECT,UPDATE',
  subject_links: 'DELETE,INSERT,SELECT,UPDATE',
  subject_unique_keys: 'DELETE,INSERT,SELECT',
  subjects: 'DELETE,INSERT,SELECT,UPDATE',
};

/** The query: table rights per role, as "table -> sorted list". */
const RIGHTS_SQL = `
  select table_name, string_agg(privilege_type, ',' order by privilege_type) as privs
  from information_schema.role_table_grants
  where table_schema = 'public' and grantee = $1
  group by table_name order by table_name`;

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(await readFile('tests/db/supabase-shim.sql', 'utf8'));
  for (const file of (await readdir('supabase/migrations')).filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec(await readFile(`supabase/migrations/${file}`, 'utf8'));
  }
});
afterAll(async () => {
  await db.close();
});

/** Returns { table: "RIGHT,RIGHT" } for one role. */
async function rightsOf(role: string): Promise<Record<string, string>> {
  const { rows } = await db.query<{ table_name: string; privs: string }>(RIGHTS_SQL, [role]);
  return Object.fromEntries(rows.map((r) => [r.table_name, r.privs]));
}

describe('table rights for the API roles', () => {
  it('signed-out visitors (anon) have no rights on any table', async () => {
    expect(await rightsOf('anon')).toEqual({});
  });

  it('signed-in users have exactly the intended rights, and never TRUNCATE', async () => {
    expect(await rightsOf('authenticated')).toEqual(EXPECTED_AUTHENTICATED);
  });

  it('on documents, signed-in users may update only the four review columns', async () => {
    const { rows } = await db.query<{ column_name: string }>(
      `select column_name from information_schema.column_privileges
       where table_schema = 'public' and table_name = 'documents' and grantee = 'authenticated' and privilege_type = 'UPDATE'
       order by column_name`,
    );
    expect(rows.map((r) => r.column_name)).toEqual(['credential_id', 'review_note', 'reviewed_by', 'status']);
  });

  it('on company_members, signed-in users may update only the role column', async () => {
    const { rows } = await db.query<{ column_name: string }>(
      `select column_name from information_schema.column_privileges
       where table_schema = 'public' and table_name = 'company_members' and grantee = 'authenticated' and privilege_type = 'UPDATE'
       order by column_name`,
    );
    expect(rows.map((r) => r.column_name)).toEqual(['role']);
  });

  it('tables added later start with no API rights', async () => {
    await db.exec('create table public.later_table (id int)');
    expect((await rightsOf('authenticated')).later_table).toBeUndefined();
    expect((await rightsOf('anon')).later_table).toBeUndefined();
    await db.exec('drop table public.later_table');
  });
});
