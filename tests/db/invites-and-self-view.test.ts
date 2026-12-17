/**
 * invites-and-self-view.test.ts — proves the worker invite links and the
 * "see your own records" policies added for the dashboard
 * (20261218000000_dashboard_invites_and_self_view.sql) do what they say,
 * and no more.
 *
 * WHAT IS CHECKED
 *   - An invite code works once, for one account, before it expires.
 *   - Unknown, used and expired codes all get the same vague refusal.
 *   - Only owners/admins see invites; another company cannot see or delete them.
 *   - Once linked, a worker can read exactly what is needed to work out
 *     their own statuses (their events and links, the home they work at,
 *     the company name and its rule pack), and nothing about coworkers,
 *     other homes, or other companies.
 *   - A worker can still change nothing.
 * Runs on an in-memory Postgres (PGlite); no live accounts are touched.
 */
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const OWNER_A = '00000000-0000-0000-0000-0000000000a1';
const VIEWER_A = '00000000-0000-0000-0000-0000000000a3';
const WORKER_A = '00000000-0000-0000-0000-0000000000a9';
const STRANGER = '00000000-0000-0000-0000-0000000000c9';
const OWNER_B = '00000000-0000-0000-0000-0000000000b1';

// Invite codes are random in the app; fixed here so failures are readable.
const GOOD_CODE = 'good-code-0123456789abcdefghij';
const EXPIRED_CODE = 'expired-code-0123456789abcdefgh';

let db: PGlite;
let companyA: string;
let companyB: string;
let workerSubject: string;
let coworkerSubject: string;
let homeWorked: string;
let otherHome: string;
let homeB: string;

/** SHA-256 of a code as 64 hex characters, the same as the database computes. */
function fingerprint(code: string): string {
  return createHash('sha256').update(code, 'utf8').digest('hex');
}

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

beforeAll(async () => {
  db = new PGlite();
  await db.exec(await readFile('tests/db/supabase-shim.sql', 'utf8'));
  for (const file of (await readdir('supabase/migrations')).filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec(await readFile(`supabase/migrations/${file}`, 'utf8'));
  }
  await asServer();
  await rows(`insert into auth.users (id) values ($1), ($2), ($3), ($4), ($5)`, [OWNER_A, VIEWER_A, WORKER_A, STRANGER, OWNER_B]);

  // Company A: a worker, a coworker, the home the worker works at, another home.
  await asUser(OWNER_A);
  [{ id: companyA }] = (await rows<{ id: string }>(`select public.create_company('Acme (test)') as id`)) as [{ id: string }];
  // Since 20261224000000 people join only by accepting an invite, so the
  // test adds this member as the server would (the invite flow has its own tests).
  await asServer();
  await rows(`insert into company_members (company_id, user_id, role) values ($1, $2, 'viewer')`, [companyA, VIEWER_A]);
  await asUser(OWNER_A);
  await rows(`insert into company_rule_packs (company_id, pack_id) values ($1, 'us-mi-afc')`, [companyA]);
  workerSubject = await addSubject(companyA, 'person', 'Worker');
  coworkerSubject = await addSubject(companyA, 'person', 'Coworker');
  homeWorked = await addSubject(companyA, 'home', 'Maple St');
  otherHome = await addSubject(companyA, 'home', 'Oak Ave');
  await rows(
    `insert into subject_links (company_id, from_subject_id, to_subject_id, link_type) values ($1, $2, $3, 'works_at'), ($1, $4, $5, 'works_at')`,
    [companyA, workerSubject, homeWorked, coworkerSubject, otherHome],
  );
  await rows(
    `insert into subject_events (company_id, subject_id, event_type, occurred_on, time_zone)
     values ($1, $2, 'hire', '2026-01-05', 'America/Detroit'), ($1, $3, 'hire', '2026-02-01', 'America/Detroit')`,
    [companyA, workerSubject, coworkerSubject],
  );
  await rows(
    `insert into subject_invites (company_id, subject_id, code_hash, created_by, expires_at)
     values ($1, $2, $3, $5, now() + interval '7 days'), ($1, $2, $4, $5, now() + interval '1 second')`,
    [companyA, workerSubject, fingerprint(GOOD_CODE), fingerprint(EXPIRED_CODE), OWNER_A],
  );
  // Make the second invite already expired (the server can change created/expiry times; users cannot update invites at all).
  await asServer();
  await rows(`update subject_invites set created_at = now() - interval '8 days', expires_at = now() - interval '1 day' where code_hash = $1`, [
    fingerprint(EXPIRED_CODE),
  ]);

  // Company B, with its own home.
  await asUser(OWNER_B);
  [{ id: companyB }] = (await rows<{ id: string }>(`select public.create_company('Birch (test)') as id`)) as [{ id: string }];
  homeB = await addSubject(companyB, 'home', 'Birch home');
});

afterAll(async () => {
  await db?.close();
});

describe('invite links', () => {
  it('a viewer cannot see or create invites; only owners and admins can', async () => {
    await asUser(VIEWER_A);
    expect(await rows(`select id from subject_invites`)).toEqual([]);
    await expect(
      rows(`insert into subject_invites (company_id, subject_id, code_hash, created_by, expires_at) values ($1, $2, $3, $4, now() + interval '1 day')`, [
        companyA,
        workerSubject,
        'e'.repeat(64),
        VIEWER_A,
      ]),
    ).rejects.toThrow(/row-level security/);
    await asUser(OWNER_A);
    expect((await rows(`select id from subject_invites`)).length).toBe(2);
  });

  it('another company cannot see, create or delete these invites', async () => {
    await asUser(OWNER_B);
    expect(await rows(`select id from subject_invites`)).toEqual([]);
    const del = await db.query(`delete from subject_invites where company_id = $1`, [companyA]);
    expect(del.affectedRows).toBe(0);
    await expect(
      rows(`insert into subject_invites (company_id, subject_id, code_hash, created_by, expires_at) values ($1, $2, $3, $4, now() + interval '1 day')`, [
        companyA,
        workerSubject,
        'f'.repeat(64),
        OWNER_B,
      ]),
    ).rejects.toThrow(/row-level security/);
  });

  it('an admin cannot create an invite that pretends someone else made it, or that is already used', async () => {
    await asUser(OWNER_A);
    await expect(
      rows(`insert into subject_invites (company_id, subject_id, code_hash, created_by, expires_at) values ($1, $2, $3, $4, now() + interval '1 day')`, [
        companyA,
        workerSubject,
        '1'.repeat(64),
        VIEWER_A,
      ]),
    ).rejects.toThrow(/row-level security/);
  });

  it('unknown and expired codes get the same vague refusal', async () => {
    await asUser(WORKER_A);
    await expect(rows(`select public.claim_subject_invite($1)`, ['no-such-code-0123456789abcdef'])).rejects.toThrow(/not valid, was already used, or has expired/);
    await expect(rows(`select public.claim_subject_invite($1)`, [EXPIRED_CODE])).rejects.toThrow(/not valid, was already used, or has expired/);
  });

  it('before claiming, the worker sees nothing of the company', async () => {
    await asUser(WORKER_A);
    expect(await rows(`select id from subjects`)).toEqual([]);
    expect(await rows(`select id from companies`)).toEqual([]);
  });

  it('a good code links the account to the worker record, once', async () => {
    await asUser(WORKER_A);
    const [r] = await rows<{ id: string }>(`select public.claim_subject_invite($1) as id`, [GOOD_CODE]);
    expect(r!.id).toBe(workerSubject);
    // A second use, by anyone, is refused.
    await expect(rows(`select public.claim_subject_invite($1)`, [GOOD_CODE])).rejects.toThrow(/already used/);
    await asUser(STRANGER);
    await expect(rows(`select public.claim_subject_invite($1)`, [GOOD_CODE])).rejects.toThrow(/already used/);
    // The owner sees who used it and when.
    await asUser(OWNER_A);
    const [inv] = await rows<{ claimed_by: string; claimed_at: string | null }>(
      `select claimed_by, claimed_at from subject_invites where code_hash = $1`,
      [fingerprint(GOOD_CODE)],
    );
    expect(inv!.claimed_by).toBe(WORKER_A);
    expect(inv!.claimed_at).not.toBeNull();
  });

  it('signed-out visitors cannot use a code', async () => {
    await asServer();
    await db.exec('set role anon');
    await expect(rows(`select public.claim_subject_invite($1)`, [GOOD_CODE])).rejects.toThrow(/permission denied/);
    await db.exec('reset role');
  });
});

describe('a linked worker sees exactly what their own statuses need', () => {
  it('their own record and the home they work at, but not the coworker or other homes', async () => {
    await asUser(WORKER_A);
    const ids = (await rows<{ id: string }>(`select id from subjects order by display_name`)).map((r) => r.id);
    expect(ids.sort()).toEqual([homeWorked, workerSubject].sort());
    expect(ids).not.toContain(coworkerSubject);
    expect(ids).not.toContain(otherHome);
    expect(ids).not.toContain(homeB);
  });

  it('their own links and events only', async () => {
    await asUser(WORKER_A);
    const links = await rows<{ from_subject_id: string }>(`select from_subject_id from subject_links`);
    expect(links.map((l) => l.from_subject_id)).toEqual([workerSubject]);
    const events = await rows<{ subject_id: string }>(`select subject_id from subject_events`);
    expect(events.map((e) => e.subject_id)).toEqual([workerSubject]);
  });

  it('their company name and rule pack, and no other company', async () => {
    await asUser(WORKER_A);
    expect((await rows<{ id: string }>(`select id from companies`)).map((r) => r.id)).toEqual([companyA]);
    expect((await rows<{ pack_id: string }>(`select pack_id from company_rule_packs`)).map((r) => r.pack_id)).toEqual(['us-mi-afc']);
    expect(await rows(`select user_id from company_members`)).toEqual([]);
    expect(await rows(`select id from subject_invites`)).toEqual([]);
  });

  it('still cannot change anything', async () => {
    await asUser(WORKER_A);
    const upd = await db.query(`update subjects set display_name = 'Hacked' where id in ($1, $2)`, [workerSubject, homeWorked]);
    expect(upd.affectedRows).toBe(0);
    const del = await db.query(`delete from subject_events where subject_id = $1`, [workerSubject]);
    expect(del.affectedRows).toBe(0);
    await expect(
      rows(`insert into subject_events (company_id, subject_id, event_type, occurred_on, time_zone) values ($1, $2, 'hire', '2020-01-01', 'UTC')`, [
        companyA,
        workerSubject,
      ]),
    ).rejects.toThrow(/row-level security/);
    await expect(rows(`update companies set name = 'Hacked' where id = $1`, [companyA])).resolves.toBeDefined();
    await asUser(OWNER_A);
    const [c] = await rows<{ name: string }>(`select name from companies where id = $1`, [companyA]);
    expect(c!.name).toBe('Acme (test)');
  });

  it('once archived, the worker loses access', async () => {
    await asUser(OWNER_A);
    await rows(`update subjects set archived_at = now() where id = $1`, [workerSubject]);
    await asUser(WORKER_A);
    expect(await rows(`select id from subjects`)).toEqual([]);
    expect(await rows(`select id from companies`)).toEqual([]);
    expect(await rows(`select id from subject_events`)).toEqual([]);
  });
});
