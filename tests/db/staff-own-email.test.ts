/**
 * staff-own-email.test.ts — proves the "person's own email" flag added in
 * 20261220000000_staff_own_email.sql does what it says, and no more.
 *
 * WHAT IS CHECKED
 *   - An owner can save a staff member's own email on their record.
 *   - Each record has at most one own email.
 *   - The flag only goes on an email tied to a record (not company-wide,
 *     not a text-message number).
 *   - Another company cannot see, add, change or delete it (house rule 4).
 *   - A viewer can read it but cannot change it.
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
let companyB: string;
let staffA: string;
let coworkerA: string;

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

/** Adds one subject as the signed-in owner and returns its id. */
async function addSubject(company: string, kind: string, name: string): Promise<string> {
  const [s] = await rows<{ id: string }>(
    `insert into subjects (company_id, kind, display_name, time_zone) values ($1, $2, $3, 'America/Detroit') returning id`,
    [company, kind, name],
  );
  return s!.id;
}

/** Saves an own email for a record as the signed-in user; returns the new row's id. */
async function addOwnEmail(company: string, subject: string, address: string): Promise<string> {
  const [c] = await rows<{ id: string }>(
    `insert into notification_contacts (company_id, subject_id, channel, address, is_subject_self)
     values ($1, $2, 'email', $3, true) returning id`,
    [company, subject, address],
  );
  return c!.id;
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
  // Since 20261224000000 people join only by accepting an invite, so the
  // test adds this member as the server would (the invite flow has its own tests).
  await asServer();
  await rows(`insert into company_members (company_id, user_id, role) values ($1, $2, 'viewer')`, [companyA, VIEWER_A]);
  await asUser(OWNER_A);
  staffA = await addSubject(companyA, 'person', 'Jane D.');
  coworkerA = await addSubject(companyA, 'person', 'Sam K.');

  await asUser(OWNER_B);
  [{ id: companyB }] = (await rows<{ id: string }>(`select public.create_company('Birch (test)') as id`)) as [{ id: string }];
});

afterAll(async () => {
  await db?.close();
});

describe("a staff member's own email", () => {
  it('an owner can save it, and it is off for ordinary reminder contacts', async () => {
    await asUser(OWNER_A);
    await addOwnEmail(companyA, staffA, 'jane@example.com');
    await rows(`insert into notification_contacts (company_id, subject_id, channel, address) values ($1, $2, 'email', 'manager@example.com')`, [
      companyA,
      staffA,
    ]);
    const saved = await rows<{ address: string; is_subject_self: boolean }>(
      `select address, is_subject_self from notification_contacts where subject_id = $1 order by address`,
      [staffA],
    );
    expect(saved).toEqual([
      { address: 'jane@example.com', is_subject_self: true },
      { address: 'manager@example.com', is_subject_self: false },
    ]);
  });

  it('allows only one own email per record', async () => {
    await asUser(OWNER_A);
    await expect(addOwnEmail(companyA, staffA, 'jane.other@example.com')).rejects.toThrow(/notification_contacts_one_self_idx|duplicate key/);
    // A different person can have their own.
    await addOwnEmail(companyA, coworkerA, 'sam@example.com');
  });

  it('cannot be company-wide or a text-message number', async () => {
    await asUser(OWNER_A);
    await expect(
      rows(`insert into notification_contacts (company_id, channel, address, is_subject_self) values ($1, 'email', 'office@example.com', true)`, [companyA]),
    ).rejects.toThrow(/notification_contacts_self_needs_subject/);
    await expect(
      rows(
        `insert into notification_contacts (company_id, subject_id, channel, address, sms_consent_at, is_subject_self)
         values ($1, $2, 'sms', '+13135550100', now(), true)`,
        [companyA, coworkerA],
      ),
    ).rejects.toThrow(/notification_contacts_self_needs_subject/);
  });

  it('a viewer can read it but cannot change it', async () => {
    await asUser(VIEWER_A);
    expect((await rows(`select id from notification_contacts where is_subject_self`)).length).toBe(2);
    const changed = await rows(`update notification_contacts set address = 'x@example.com' where subject_id = $1 and is_subject_self returning id`, [staffA]);
    expect(changed).toEqual([]);
  });

  it('another company cannot see, add, change or delete it', async () => {
    await asUser(OWNER_B);
    expect(await rows(`select id from notification_contacts`)).toEqual([]);
    expect(await rows(`update notification_contacts set address = 'evil@example.com' where is_subject_self returning id`)).toEqual([]);
    expect(await rows(`delete from notification_contacts where is_subject_self returning id`)).toEqual([]);
    // Pointing a contact at another company's record is refused.
    await expect(addOwnEmail(companyA, staffA, 'evil@example.com')).rejects.toThrow(/row-level security/);
    await expect(addOwnEmail(companyB, staffA, 'evil@example.com')).rejects.toThrow();

    // Company A's rows are untouched.
    await asUser(OWNER_A);
    const own = await rows<{ address: string }>(`select address from notification_contacts where subject_id = $1 and is_subject_self`, [staffA]);
    expect(own).toEqual([{ address: 'jane@example.com' }]);
  });
});
