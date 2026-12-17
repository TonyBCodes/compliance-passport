/**
 * owner-self-staff.test.ts — proves the database allows "add me as a staff
 * member" (the first sign-in question "Do you also work in your homes?",
 * owner's ask, Dec 16, 2026 ET) and nothing more.
 *
 * The app saves the owner's own staff record with subjects.account_user_id
 * set to their own login, the same link an accepted invite makes. No new
 * table or migration is needed, so these tests check the EXISTING rules
 * hold for this new use (house rule 4):
 *   - An owner can add a staff record linked to themself, and then sees it
 *     both as a company member and through "see your own records".
 *   - Another company cannot see that record, cannot take it over by
 *     linking it to their own login, and cannot add a self-linked record
 *     inside the first company.
 *   - A viewer (read-only member) cannot add or change one.
 * Runs on an in-memory Postgres (PGlite); no live accounts are touched.
 */
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const OWNER_A = '00000000-0000-0000-0000-0000000000a1';
const VIEWER_A = '00000000-0000-0000-0000-0000000000a3';
const OWNER_B = '00000000-0000-0000-0000-0000000000b1';

let db: PGlite;
let companyA: string;
let ownerRecordA: string;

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

/** Runs one query and returns its rows. */
async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query<T>(sql, params)).rows;
}

/**
 * addLinkedPerson — as the signed-in user, adds a staff record ("person")
 * to a company, linked to the given login. Returns the new record's id.
 */
async function addLinkedPerson(company: string, name: string, accountUserId: string): Promise<string> {
  const [s] = await rows<{ id: string }>(
    `insert into subjects (company_id, kind, display_name, time_zone, attributes, account_user_id)
     values ($1, 'person', $2, 'America/Detroit', '{"roles":["licensee_or_administrator"]}', $3) returning id`,
    [company, name, accountUserId],
  );
  return s!.id;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(await readFile('tests/db/supabase-shim.sql', 'utf8'));
  for (const file of (await readdir('supabase/migrations')).filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec(await readFile(`supabase/migrations/${file}`, 'utf8'));
  }
  await asServer();
  await rows(`insert into auth.users (id) values ($1), ($2), ($3)`, [OWNER_A, VIEWER_A, OWNER_B]);

  await asUser(OWNER_A);
  [{ id: companyA }] = (await rows<{ id: string }>(`select public.create_company('Acme (test)') as id`)) as [{ id: string }];
  await rows(`insert into company_members (company_id, user_id, role) values ($1, $2, 'viewer')`, [companyA, VIEWER_A]);

  await asUser(OWNER_B);
  await rows(`select public.create_company('Birch (test)')`);
});

afterAll(async () => {
  await db?.close();
});

describe('the owner as their own first staff member', () => {
  it('an owner can add a staff record linked to their own login', async () => {
    await asUser(OWNER_A);
    ownerRecordA = await addLinkedPerson(companyA, 'Pat O. (owner)', OWNER_A);
    const saved = await rows<{ account_user_id: string }>(`select account_user_id from subjects where id = $1`, [ownerRecordA]);
    expect(saved).toEqual([{ account_user_id: OWNER_A }]);
  });

  it('the owner finds it by their own login, which is how "My documents" finds it', async () => {
    await asUser(OWNER_A);
    const mine = await rows<{ id: string }>(`select id from subjects where account_user_id = $1 and archived_at is null`, [OWNER_A]);
    expect(mine.map((r) => r.id)).toEqual([ownerRecordA]);
  });

  it('another company cannot see it, take it over, or add a self-linked record inside the first company', async () => {
    await asUser(OWNER_B);
    expect(await rows(`select id from subjects where id = $1`, [ownerRecordA])).toEqual([]);
    // Taking it over (linking it to their own login) quietly matches nothing.
    expect(await rows(`update subjects set account_user_id = $1 where id = $2 returning id`, [OWNER_B, ownerRecordA])).toEqual([]);
    // Adding a record linked to themself inside company A is refused.
    await expect(addLinkedPerson(companyA, 'Intruder', OWNER_B)).rejects.toThrow(/row-level security/);

    await asUser(OWNER_A);
    const after = await rows<{ account_user_id: string }>(`select account_user_id from subjects where id = $1`, [ownerRecordA]);
    expect(after).toEqual([{ account_user_id: OWNER_A }]);
  });

  it('a viewer can read it but cannot add or change one', async () => {
    await asUser(VIEWER_A);
    expect((await rows(`select id from subjects where id = $1`, [ownerRecordA])).length).toBe(1);
    await expect(addLinkedPerson(companyA, 'Viewer self', VIEWER_A)).rejects.toThrow(/row-level security/);
    expect(await rows(`update subjects set account_user_id = $1 where id = $2 returning id`, [VIEWER_A, ownerRecordA])).toEqual([]);
  });
});
