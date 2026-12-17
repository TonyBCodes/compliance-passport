/**
 * duplicate-keys.test.ts — proves the duplicate checks and company details
 * added in 20261221000000_company_details_and_duplicate_keys.sql work, and
 * that companies stay apart (house rule 4).
 *
 * WHAT IS CHECKED
 *   - The same home fingerprint twice in one company is refused.
 *   - The same fingerprint in two DIFFERENT companies is fine for
 *     "company" rules (two companies may each have a 1 Main St) but
 *     refused for "all_companies" rules (one license number, one home).
 *   - set_subject_keys is all-or-nothing and says which rule failed.
 *   - Another company cannot see, add or delete a company's fingerprints,
 *     and a viewer cannot change them.
 *   - Owners can save the new company details; another company cannot.
 * Runs on an in-memory Postgres (PGlite); no live accounts are touched.
 */
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const OWNER_A = '00000000-0000-0000-0000-0000000000a1';
const VIEWER_A = '00000000-0000-0000-0000-0000000000a3';
const OWNER_B = '00000000-0000-0000-0000-0000000000b1';

// Made-up fingerprints (any 64 hex characters will do for the database).
const ADDRESS = 'a'.repeat(64);
const OTHER_ADDRESS = 'b'.repeat(64);
const LICENSE = 'c'.repeat(64);

let db: PGlite;
let companyA: string;
let companyB: string;
let homeA1: string;
let homeA2: string;
let homeB1: string;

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

/** Adds a home as the signed-in owner and returns its id. */
async function addHome(company: string, name: string): Promise<string> {
  const [s] = await rows<{ id: string }>(
    `insert into subjects (company_id, kind, display_name, time_zone) values ($1, 'home', $2, 'America/Detroit') returning id`,
    [company, name],
  );
  return s!.id;
}

/** Calls set_subject_keys as the signed-in user. */
async function setKeys(subject: string, keys: { key_name: string; scope: string; value_hash: string }[]) {
  await rows(`select public.set_subject_keys($1, $2::jsonb)`, [subject, JSON.stringify(keys)]);
}

const addressKey = (hash: string) => ({ key_name: 'us-mi-afc:home:address', scope: 'company', value_hash: hash });
const licenseKey = (hash: string) => ({ key_name: 'us-mi-afc:home:facility_license', scope: 'all_companies', value_hash: hash });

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
  // Since 20261224000000 people join only by accepting an invite, so the
  // test adds this member as the server would (the invite flow has its own tests).
  await asServer();
  await rows(`insert into company_members (company_id, user_id, role) values ($1, $2, 'viewer')`, [companyA, VIEWER_A]);
  await asUser(OWNER_A);
  homeA1 = await addHome(companyA, 'Maple St');
  homeA2 = await addHome(companyA, 'Oak St');

  await asUser(OWNER_B);
  [{ id: companyB }] = (await rows<{ id: string }>(`select public.create_company('Birch (test)') as id`)) as [{ id: string }];
  homeB1 = await addHome(companyB, 'Birch home');
});

afterAll(async () => {
  await db?.close();
});

describe('duplicate checks (subject_unique_keys)', () => {
  it('saves a home’s fingerprints', async () => {
    await asUser(OWNER_A);
    await setKeys(homeA1, [addressKey(ADDRESS), licenseKey(LICENSE)]);
    const saved = await rows<{ key_name: string }>(`select key_name from subject_unique_keys where subject_id = $1 order by key_name`, [homeA1]);
    expect(saved.map((r) => r.key_name)).toEqual(['us-mi-afc:home:address', 'us-mi-afc:home:facility_license']);
  });

  it('refuses a second home in the same company with the same address, and says which rule', async () => {
    await asUser(OWNER_A);
    await expect(setKeys(homeA2, [addressKey(ADDRESS)])).rejects.toThrow(/duplicate_key:us-mi-afc:home:address/);
    // A different address is fine.
    await setKeys(homeA2, [addressKey(OTHER_ADDRESS)]);
  });

  it('is all or nothing: a clash leaves the old fingerprints as they were', async () => {
    await asUser(OWNER_A);
    await expect(setKeys(homeA2, [addressKey('d'.repeat(64)), licenseKey(LICENSE)])).rejects.toThrow(/duplicate_key:us-mi-afc:home:facility_license/);
    const kept = await rows<{ value_hash: string }>(`select value_hash from subject_unique_keys where subject_id = $1`, [homeA2]);
    expect(kept).toEqual([{ value_hash: OTHER_ADDRESS }]);
  });

  it('lets another company have the same address (company rule) but not the same license (all-companies rule)', async () => {
    await asUser(OWNER_B);
    await setKeys(homeB1, [addressKey(ADDRESS)]);
    await expect(setKeys(homeB1, [addressKey(ADDRESS), licenseKey(LICENSE)])).rejects.toThrow(/duplicate_key:us-mi-afc:home:facility_license/);
  });

  it('frees the license once the first company archives its home (empty list)', async () => {
    await asUser(OWNER_A);
    await setKeys(homeA1, []);
    await asUser(OWNER_B);
    await setKeys(homeB1, [addressKey(ADDRESS), licenseKey(LICENSE)]);
    // And now company A could not take it back.
    await asUser(OWNER_A);
    await expect(setKeys(homeA1, [licenseKey(LICENSE)])).rejects.toThrow(/duplicate_key/);
  });

  it('another company cannot see, add or delete a company’s fingerprints', async () => {
    await asUser(OWNER_B);
    const seen = await rows<{ company_id: string }>(`select company_id from subject_unique_keys`);
    expect(seen.every((r) => r.company_id === companyB)).toBe(true);
    expect(await rows(`delete from subject_unique_keys where company_id = $1 returning id`, [companyA])).toEqual([]);
    await expect(
      rows(`insert into subject_unique_keys (company_id, subject_id, key_name, scope, value_hash) values ($1, $2, 'x', 'company', $3)`, [
        companyA,
        homeA2,
        'e'.repeat(64),
      ]),
    ).rejects.toThrow(/row-level security/);
    // Nor can they use the function on another company's home.
    await expect(setKeys(homeA2, [])).rejects.toThrow(/record not found/);
    await asUser(OWNER_A);
    expect((await rows(`select id from subject_unique_keys where subject_id = $1`, [homeA2])).length).toBe(1);
  });

  it('a viewer can read fingerprints but cannot change them', async () => {
    await asUser(VIEWER_A);
    expect((await rows(`select id from subject_unique_keys`)).length).toBe(1);
    expect(await rows(`delete from subject_unique_keys returning id`)).toEqual([]);
    // Adding through the function is refused...
    await expect(setKeys(homeA2, [addressKey('9'.repeat(64))])).rejects.toThrow(/row-level security/);
    // ...and "remove them all" quietly removes nothing.
    await setKeys(homeA2, []);
    await asUser(OWNER_A);
    expect((await rows(`select id from subject_unique_keys where subject_id = $1`, [homeA2])).length).toBe(1);
  });

  it('refuses a fingerprint that is not a 64-character hash', async () => {
    await asUser(OWNER_A);
    await expect(setKeys(homeA2, [addressKey('123 Main St')])).rejects.toThrow(/value_hash/);
  });
});

describe('company details', () => {
  it('an owner can save them', async () => {
    await asUser(OWNER_A);
    const saved = await rows(
      `update companies set legal_name = 'Acme Care LLC', phone = '313-555-0100', mailing_city = 'Detroit', approx_location_count = 4
       where id = $1 returning id`,
      [companyA],
    );
    expect(saved.length).toBe(1);
  });

  it('another company and a viewer cannot change them', async () => {
    await asUser(OWNER_B);
    expect(await rows(`update companies set phone = '000' where id = $1 returning id`, [companyA])).toEqual([]);
    await asUser(VIEWER_A);
    expect(await rows(`update companies set phone = '000' where id = $1 returning id`, [companyA])).toEqual([]);
    await asUser(OWNER_A);
    expect(await rows(`select phone from companies where id = $1`, [companyA])).toEqual([{ phone: '313-555-0100' }]);
  });

  it('refuses a home count outside 1 to 10,000', async () => {
    await asUser(OWNER_A);
    await expect(rows(`update companies set approx_location_count = 0 where id = $1`, [companyA])).rejects.toThrow(/check/);
  });
});
