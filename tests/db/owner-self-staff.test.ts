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
  // Since 20261224000000 people join only by accepting an invite, so the
  // test adds this member as the server would (the invite flow has its own tests).
  await asServer();
  await rows(`insert into company_members (company_id, user_id, role) values ($1, $2, 'viewer')`, [companyA, VIEWER_A]);
  await asUser(OWNER_A);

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

// Migration 20261222000000: a login link can only be to your own login,
// only on an unlinked record, and invites are limited per day.
describe('login links are only ever to your own login', () => {
  const WORKER = '00000000-0000-0000-0000-0000000000a9';
  let janeA: string;

  beforeAll(async () => {
    await asServer();
    await rows(`insert into auth.users (id) values ($1)`, [WORKER]);
    await asUser(OWNER_A);
    const [s] = await rows<{ id: string }>(
      `insert into subjects (company_id, kind, display_name, time_zone) values ($1, 'person', 'Jane D.', 'America/Detroit') returning id`,
      [companyA],
    );
    janeA = s!.id;
  });

  it("an owner cannot link a record to someone else's login, on insert or update", async () => {
    await asUser(OWNER_A);
    await expect(addLinkedPerson(companyA, 'Stranger link', OWNER_B)).rejects.toThrow(/only be linked to your own login/);
    await expect(rows(`update subjects set account_user_id = $1 where id = $2`, [WORKER, janeA])).rejects.toThrow(/only be linked to your own login/);
  });

  it('a worker can still claim their record with an invite, and then nobody can take it over', async () => {
    // The invite path (claim_subject_invite) links the worker's own login.
    await asUser(OWNER_A);
    const code = 'a-test-invite-code-that-is-long-enough';
    await rows(
      `insert into subject_invites (company_id, subject_id, code_hash, created_by, expires_at)
       values ($1, $2, encode(sha256(convert_to($3, 'UTF8')), 'hex'), $4, now() + interval '7 days')`,
      [companyA, janeA, code, OWNER_A],
    );
    await asUser(WORKER);
    await rows(`select public.claim_subject_invite($1)`, [code]);

    // The owner cannot move Jane's claimed record onto their own login.
    await asUser(OWNER_A);
    await expect(rows(`update subjects set account_user_id = $1 where id = $2`, [OWNER_A, janeA])).rejects.toThrow(/already linked to another login/);
    const after = await rows<{ account_user_id: string }>(`select account_user_id from subjects where id = $1`, [janeA]);
    expect(after).toEqual([{ account_user_id: WORKER }]);
  });

  it('an owner can remove a link (e.g. when someone leaves), and other changes to the record still work', async () => {
    await asUser(OWNER_A);
    await rows(`update subjects set display_name = 'Jane Doe' where id = $1`, [janeA]);
    await rows(`update subjects set account_user_id = null where id = $1`, [janeA]);
    expect(await rows(`select account_user_id from subjects where id = $1`, [janeA])).toEqual([{ account_user_id: null }]);
  });

  it('server code (no signed-in person) is not limited', async () => {
    await asServer();
    await rows(`update subjects set account_user_id = $1 where id = $2`, [WORKER, janeA]);
    expect(await rows(`select account_user_id from subjects where id = $1`, [janeA])).toEqual([{ account_user_id: WORKER }]);
  });
});

describe('daily invite limits', () => {
  /** Makes one invite for a record as the signed-in owner. */
  async function invite(subject: string, n: number) {
    await rows(
      `insert into subject_invites (company_id, subject_id, code_hash, created_by, expires_at)
       values ($1, $2, encode(sha256(convert_to($3, 'UTF8')), 'hex'), $4, now() + interval '7 days')`,
      [companyA, subject, `limit-test-${subject}-${n}`, OWNER_A],
    );
  }

  it('allows 5 invites a day for one record, then refuses with a plain reason', async () => {
    await asUser(OWNER_A);
    const [s] = await rows<{ id: string }>(
      `insert into subjects (company_id, kind, display_name, time_zone) values ($1, 'person', 'Lee M.', 'America/Detroit') returning id`,
      [companyA],
    );
    for (let i = 0; i < 5; i++) await invite(s!.id, i);
    await expect(invite(s!.id, 99)).rejects.toThrow(/invite_limit: this person has had 5 invites/);
  });

  it('allows 100 invites a day for a company, then refuses', async () => {
    await asUser(OWNER_A);
    const existing = (await rows<{ n: number }>(`select count(*)::int as n from subject_invites where company_id = $1`, [companyA]))[0]!.n;
    // Spread over many records so the per-record limit is not what stops it.
    let made = existing;
    let i = 0;
    while (made < 100) {
      const [s] = await rows<{ id: string }>(
        `insert into subjects (company_id, kind, display_name, time_zone) values ($1, 'person', $2, 'America/Detroit') returning id`,
        [companyA, `Bulk ${i}`],
      );
      for (let k = 0; k < 4 && made < 100; k++, made++) await invite(s!.id, k);
      i++;
    }
    const [last] = await rows<{ id: string }>(
      `insert into subjects (company_id, kind, display_name, time_zone) values ($1, 'person', 'One too many', 'America/Detroit') returning id`,
      [companyA],
    );
    await expect(invite(last!.id, 0)).rejects.toThrow(/invite_limit: your company has sent 100 invites/);
  });
});

describe('daily invite limit per person', () => {
  it('stops one person getting around the company limit by making another company', async () => {
    // OWNER_A has already made 100 invites today (tests above), all in
    // company A. A brand-new company of theirs is still refused.
    // Since 20261224000000 create_company refuses someone already in a
    // company, so the second company is set up the way support would (as
    // the server). The limit must still hold across both.
    await asServer();
    const [{ id: second }] = (await rows<{ id: string }>(`insert into companies (name) values ('Acme Two (test)') returning id`)) as [{ id: string }];
    await rows(`insert into company_members (company_id, user_id, role) values ($1, $2, 'owner')`, [second, OWNER_A]);
    await asUser(OWNER_A);
    const [s] = await rows<{ id: string }>(
      `insert into subjects (company_id, kind, display_name, time_zone) values ($1, 'person', 'New hire', 'America/Detroit') returning id`,
      [second],
    );
    await expect(
      rows(
        `insert into subject_invites (company_id, subject_id, code_hash, created_by, expires_at)
         values ($1, $2, encode(sha256(convert_to('per-person-limit-test', 'UTF8')), 'hex'), $3, now() + interval '7 days')`,
        [second, s!.id, OWNER_A],
      ),
    ).rejects.toThrow(/invite_limit: you have sent 100 invites/);
  });
});
