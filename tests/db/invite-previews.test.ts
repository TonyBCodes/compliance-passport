/**
 * invite-previews.test.ts — proves the two "who is this invite for?"
 * functions in migration 20261225000000_invite_previews_and_one_record_per_login.sql
 * show only what the "check this invite" page needs, and only for a live
 * code; and that one login can be linked to at most one current record per
 * company (the same migration).
 *
 * Why the page exists: the owner opened a staff invite while logged in as
 * themself, and the link silently linked the owner's own login (owner's
 * report, Dec 16, 2026 ~10:57 PM ET). Now a logged-in person sees who the
 * invite is for and chooses to continue or switch accounts.
 * Runs on an in-memory Postgres (PGlite); no live accounts are touched.
 */
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const OWNER = '00000000-0000-0000-0000-0000000000a1';
const SOMEONE = '00000000-0000-0000-0000-0000000000c1';

const STAFF_CODE = 'staff-preview-code-00000000';
const TEAM_CODE = 'team-preview-code-000000000';

let db: PGlite;
let company: string;

/** Server mode: no signed-in user. */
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

/** sha256hex — the fingerprint the app stores for a code. */
const sha256hex = (code: string) => createHash('sha256').update(code, 'utf8').digest('hex');

beforeAll(async () => {
  db = new PGlite();
  await db.exec(await readFile('tests/db/supabase-shim.sql', 'utf8'));
  for (const file of (await readdir('supabase/migrations')).filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec(await readFile(`supabase/migrations/${file}`, 'utf8'));
  }
  await asServer();
  await rows(`insert into auth.users (id, email, email_confirmed_at) values ($1, 'owner@example.com', now()), ($2, 'someone@example.com', now())`, [
    OWNER,
    SOMEONE,
  ]);

  await asUser(OWNER);
  [{ id: company }] = (await rows<{ id: string }>(`select public.create_company('Maple Care (test)') as id`)) as [{ id: string }];
  const [p] = await rows<{ id: string }>(
    `insert into subjects (company_id, kind, display_name, time_zone) values ($1, 'person', 'Jane D.', 'America/Detroit') returning id`,
    [company],
  );
  await rows(
    `insert into subject_invites (company_id, subject_id, code_hash, created_by, expires_at) values ($1, $2, $3, $4, now() + interval '7 days')`,
    [company, p!.id, sha256hex(STAFF_CODE), OWNER],
  );
  await rows(
    `insert into company_invites (company_id, email, role, code_hash, created_by, expires_at)
     values ($1, 'office@maple.example', 'admin', $2, $3, now() + interval '7 days')`,
    [company, sha256hex(TEAM_CODE), OWNER],
  );
});

afterAll(async () => {
  await db?.close();
});

describe('invite previews', () => {
  it('a staff invite shows the company and the person it is for', async () => {
    await asUser(SOMEONE);
    expect(await rows(`select * from public.preview_subject_invite($1)`, [STAFF_CODE])).toEqual([
      { company_name: 'Maple Care (test)', person_name: 'Jane D.', already_linked: false },
    ]);
  });

  it('a team invite shows the company, the role and a hidden-name email hint', async () => {
    await asUser(SOMEONE);
    expect(await rows(`select * from public.preview_company_invite($1)`, [TEAM_CODE])).toEqual([
      { company_name: 'Maple Care (test)', role: 'admin', email_hint: 'o***@maple.example' },
    ]);
  });

  it('unknown codes show nothing', async () => {
    await asUser(SOMEONE);
    expect(await rows(`select * from public.preview_subject_invite('no-such-code-000000000000')`)).toEqual([]);
    expect(await rows(`select * from public.preview_company_invite('no-such-code-000000000000')`)).toEqual([]);
  });

  it('used or expired codes show nothing', async () => {
    await asServer();
    await rows(`update subject_invites set claimed_by = $1, claimed_at = now()`, [SOMEONE]);
    await rows(`update company_invites set created_at = now() - interval '9 days', expires_at = now() - interval '1 day'`);
    await asUser(SOMEONE);
    expect(await rows(`select * from public.preview_subject_invite($1)`, [STAFF_CODE])).toEqual([]);
    expect(await rows(`select * from public.preview_company_invite($1)`, [TEAM_CODE])).toEqual([]);
  });

  it('signed-out visitors cannot call them', async () => {
    await db.exec('reset role');
    await db.query(`select set_config('request.jwt.claim.sub', '', false)`);
    await db.exec('set role anon');
    await expect(rows(`select * from public.preview_subject_invite($1)`, [STAFF_CODE])).rejects.toThrow(/permission denied/);
    await expect(rows(`select * from public.preview_company_invite($1)`, [TEAM_CODE])).rejects.toThrow(/permission denied/);
  });
});

describe('one current record per login per company', () => {
  const SECOND_CODE = 'second-staff-code-000000000';
  let sam: string;

  it('the preview warns when this login is already linked to someone else here', async () => {
    // SOMEONE is now linked to Jane (they claimed her invite above, as the server).
    await asUser(OWNER);
    const [p] = await rows<{ id: string }>(
      `insert into subjects (company_id, kind, display_name, time_zone) values ($1, 'person', 'Sam K.', 'America/Detroit') returning id`,
      [company],
    );
    sam = p!.id;
    await rows(
      `insert into subject_invites (company_id, subject_id, code_hash, created_by, expires_at) values ($1, $2, $3, $4, now() + interval '7 days')`,
      [company, sam, sha256hex(SECOND_CODE), OWNER],
    );
    await asServer();
    await rows(`update subjects set account_user_id = $1 where display_name = 'Jane D.'`, [SOMEONE]);
    await asUser(SOMEONE);
    expect(await rows(`select already_linked from public.preview_subject_invite($1)`, [SECOND_CODE])).toEqual([{ already_linked: true }]);
  });

  it('claiming a second record in the same company is refused, and the invite stays unused', async () => {
    await asUser(SOMEONE);
    await expect(rows(`select public.claim_subject_invite($1)`, [SECOND_CODE])).rejects.toThrow(/already_linked/);
    await asServer();
    const [inv] = await rows<{ claimed_at: string | null }>(`select claimed_at from subject_invites where subject_id = $1`, [sam]);
    expect(inv!.claimed_at).toBeNull();
  });

  it('no other path can double-link either (the unique index)', async () => {
    await asServer();
    await expect(rows(`update subjects set account_user_id = $1 where id = $2`, [SOMEONE, sam])).rejects.toThrow(/subjects_one_record_per_login/);
  });

  it('an archived record does not count', async () => {
    await asServer();
    await rows(`update subjects set archived_at = now() where display_name = 'Jane D.'`);
    await asUser(SOMEONE);
    const [r] = await rows<{ id: string }>(`select public.claim_subject_invite($1) as id`, [SECOND_CODE]);
    expect(r!.id).toBe(sam);
  });
});
