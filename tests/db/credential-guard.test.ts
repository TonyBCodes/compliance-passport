/**
 * credential-guard.test.ts — proves the database refuses fake
 * "confirmed with the source" credentials and fake "created by" records
 * (migration 20261219000000_guard_credential_writes.sql).
 *
 * WHY THIS MATTERS
 *   Owners and admins can talk to the database directly with their own
 *   sign-in, not only through our screens. A hand-made request must not be
 *   able to give a credential the top verification level (4, which only a
 *   check with the issuing source should give) or say someone else added
 *   it. A false "confirmed" badge harms customers as much as a leak.
 *   Runs on an in-memory Postgres (PGlite), with no real accounts or data.
 */
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const OWNER_A = '00000000-0000-0000-0000-0000000000a1';
const ADMIN_A = '00000000-0000-0000-0000-0000000000a2';

let db: PGlite;
let companyA: string;
let subjectA: string;

/** Server mode: no signed-in user (like the service role). */
async function asServer() {
  await db.exec('reset role');
  await db.query(`select set_config('request.jwt.claim.sub', '', false)`);
}

/** Signs in as a user and drops to the "authenticated" role. */
async function asUser(userId: string) {
  await db.exec('reset role');
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [userId]);
  await db.exec('set role authenticated');
}

/** Signed-out visitor: the "anon" role. */
async function asAnon() {
  await db.exec('reset role');
  await db.query(`select set_config('request.jwt.claim.sub', '', false)`);
  await db.exec('set role anon');
}

/** Runs one query and returns its rows. */
async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query<T>(sql, params)).rows;
}

/**
 * insertCredential — takes a level and an optional claimed creator,
 * inserts a credential for subject A as whoever is signed in now, and
 * returns the saved row's id and created_by.
 */
async function insertCredential(level: number, createdBy: string | null = null) {
  const [row] = await rows<{ id: string; created_by: string | null }>(
    `insert into credentials (company_id, subject_id, credential_type, issuer_time_zone, review_status, verification_level, created_by)
     values ($1, $2, 'mi-afc.dcs.cpr', 'America/Detroit', 'verified', $3, $4) returning id, created_by`,
    [companyA, subjectA, level, createdBy],
  );
  return row!;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(await readFile('tests/db/supabase-shim.sql', 'utf8'));
  for (const file of (await readdir('supabase/migrations')).filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec(await readFile(`supabase/migrations/${file}`, 'utf8'));
  }
  await asServer();
  await rows(`insert into auth.users (id) values ($1), ($2)`, [OWNER_A, ADMIN_A]);

  await asUser(OWNER_A);
  [{ id: companyA }] = (await rows<{ id: string }>(`select public.create_company('Acme (test)') as id`)) as [{ id: string }];
  const [s] = await rows<{ id: string }>(
    `insert into subjects (company_id, kind, display_name, time_zone) values ($1, 'person', 'Worker', 'America/Detroit') returning id`,
    [companyA],
  );
  subjectA = s!.id;
  // Since 20261224000000 people join only by accepting an invite, so the
  // test adds this member as the server would (the invite flow has its own tests).
  await asServer();
  await rows(`insert into company_members (company_id, user_id, role) values ($1, $2, 'admin')`, [companyA, ADMIN_A]);
  await asUser(OWNER_A);
});

afterAll(async () => {
  await db?.close();
});

describe('people cannot fake how or by whom a credential was checked', () => {
  it('an admin can still record a level 3 credential, and it is credited to them', async () => {
    await asUser(ADMIN_A);
    const row = await insertCredential(3);
    expect(row.created_by).toBe(ADMIN_A);
  });

  it('an owner cannot claim level 4 ("confirmed with the source")', async () => {
    await asUser(OWNER_A);
    await expect(insertCredential(4)).rejects.toThrow(/confirmed with the source/);
  });

  it('an owner cannot raise an existing credential to level 4', async () => {
    await asUser(OWNER_A);
    const row = await insertCredential(2);
    await expect(rows(`update credentials set verification_level = 4 where id = $1`, [row.id])).rejects.toThrow(
      /confirmed with the source/,
    );
  });

  it('a person cannot say someone else added a credential', async () => {
    await asUser(ADMIN_A);
    // They claim the owner added it; the database records the admin instead.
    const row = await insertCredential(3, OWNER_A);
    expect(row.created_by).toBe(ADMIN_A);
    // And the record cannot be rewritten later.
    await asUser(OWNER_A);
    await expect(rows(`update credentials set created_by = $2 where id = $1`, [row.id, OWNER_A])).rejects.toThrow(
      /cannot be changed/,
    );
  });

  it('our server (no signed-in person) may still record level 4 from a source check', async () => {
    await asServer();
    const row = await insertCredential(4);
    expect(row.created_by).toBeNull();
  });
});

describe('the app schema helpers are not open to everyone', () => {
  it('signed-out visitors cannot run the helper functions', async () => {
    await asAnon();
    await expect(rows(`select app.is_member($1)`, [companyA])).rejects.toThrow(/permission denied/);
  });

  it('signed-in people can still run the helpers row-level security needs', async () => {
    await asUser(OWNER_A);
    const [r] = await rows<{ ok: boolean }>(`select app.is_member($1) as ok`, [companyA]);
    expect(r!.ok).toBe(true);
  });
});
