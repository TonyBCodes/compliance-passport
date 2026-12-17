/**
 * company-invites.test.ts — proves the team invite rules in migration
 * 20261224000000_company_member_invites.sql (owner's ask, Dec 16, 2026 ET:
 * add admins and viewers by an invite link they must accept).
 *
 * WHAT IS CHECKED
 *   - Only an owner can make, see or cancel team invites; admins, viewers
 *     and other companies cannot (house rule 4: one company cannot read
 *     another's data).
 *   - Accepting works once, only before it expires, and only for a login
 *     whose CONFIRMED email is the invited address. The wrong login does
 *     not use the invite up.
 *   - Nobody signed in can add a member directly any more (the gap the
 *     security review found), point a member row at another login, make
 *     someone an owner, or remove or demote the owner.
 *   - An owner can switch a member between admin and viewer, and remove one.
 *   - create_company refuses someone who already belongs to a company.
 *   - Owners can list their team with emails; nobody else can.
 *   - The daily caps on team invites.
 * Runs on an in-memory Postgres (PGlite); no live accounts are touched.
 */
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Fixed ids make failures easy to read.
const OWNER_A = '00000000-0000-0000-0000-0000000000a1';
const NEW_ADMIN = '00000000-0000-0000-0000-0000000000a2'; // invited as admin
const NEW_VIEWER = '00000000-0000-0000-0000-0000000000a3'; // invited as viewer
const STRANGER = '00000000-0000-0000-0000-0000000000c1'; // has a login, never invited
const UNCONFIRMED = '00000000-0000-0000-0000-0000000000c2'; // right email, never confirmed it
const OWNER_B = '00000000-0000-0000-0000-0000000000b1';

let db: PGlite;
let companyA: string;
let companyB: string;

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

/** sha256hex — the fingerprint the app stores for a code. */
function sha256hex(code: string): string {
  return createHash('sha256').update(code, 'utf8').digest('hex');
}

/**
 * invite — as the signed-in user, makes a team invite in a company for an
 * email and role. Takes a code (any 20+ characters). Returns the invite id.
 */
async function invite(company: string, email: string, role: string, code: string, by = OWNER_A): Promise<string> {
  const [r] = await rows<{ id: string }>(
    `insert into company_invites (company_id, email, role, code_hash, created_by, expires_at)
     values ($1, $2, $3, $4, $5, now() + interval '7 days') returning id`,
    [company, email, role, sha256hex(code), by],
  );
  return r!.id;
}

/** accept — as the signed-in user, uses a code; returns the company id. */
async function accept(code: string): Promise<string> {
  const [r] = await rows<{ id: string }>(`select public.accept_company_invite($1) as id`, [code]);
  return r!.id;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(await readFile('tests/db/supabase-shim.sql', 'utf8'));
  for (const file of (await readdir('supabase/migrations')).filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec(await readFile(`supabase/migrations/${file}`, 'utf8'));
  }
  await asServer();
  await rows(
    `insert into auth.users (id, email, email_confirmed_at) values
       ($1, 'owner-a@example.com', now()),
       ($2, 'Office.Admin@Example.com', now()),
       ($3, 'viewer@example.com', now()),
       ($4, 'stranger@example.com', now()),
       ($5, 'late@example.com', null),
       ($6, 'owner-b@example.com', now())`,
    [OWNER_A, NEW_ADMIN, NEW_VIEWER, STRANGER, UNCONFIRMED, OWNER_B],
  );

  await asUser(OWNER_A);
  [{ id: companyA }] = (await rows<{ id: string }>(`select public.create_company('Acme (test)') as id`)) as [{ id: string }];
  await asUser(OWNER_B);
  [{ id: companyB }] = (await rows<{ id: string }>(`select public.create_company('Birch (test)') as id`)) as [{ id: string }];
});

afterAll(async () => {
  await db?.close();
});

describe('the direct-insert gap is closed', () => {
  it('an owner cannot add a login to their company directly', async () => {
    await asUser(OWNER_A);
    await expect(
      rows(`insert into company_members (company_id, user_id, role) values ($1, $2, 'viewer')`, [companyA, STRANGER]),
    ).rejects.toThrow(/permission denied/);
  });

  it('an owner cannot point a member row at another login or company', async () => {
    await asUser(OWNER_A);
    await expect(rows(`update company_members set user_id = $1 where company_id = $2`, [STRANGER, companyA])).rejects.toThrow(/permission denied/);
    await expect(rows(`update company_members set company_id = $1 where company_id = $2`, [companyB, companyA])).rejects.toThrow(/permission denied/);
  });

  it('nobody can change or remove the owner, even the owner', async () => {
    await asUser(OWNER_A);
    await expect(rows(`update company_members set role = 'viewer' where user_id = $1`, [OWNER_A])).rejects.toThrow(/an owner cannot be changed/);
    await expect(rows(`delete from company_members where user_id = $1`, [OWNER_A])).rejects.toThrow(/an owner cannot be changed/);
  });
});

describe('making team invites', () => {
  it('an owner can invite an admin and a viewer, and sees both', async () => {
    await asUser(OWNER_A);
    await invite(companyA, 'office.admin@example.com', 'admin', 'admin-code-0000000000000');
    await invite(companyA, 'viewer@example.com', 'viewer', 'viewer-code-000000000000');
    const mine = await rows<{ email: string }>(`select email from company_invites where company_id = $1 order by email`, [companyA]);
    expect(mine.map((r) => r.email)).toEqual(['office.admin@example.com', 'viewer@example.com']);
  });

  it('owners cannot be invited, and emails must be lower-case addresses', async () => {
    await asUser(OWNER_A);
    await expect(invite(companyA, 'boss@example.com', 'owner', 'owner-code-0000000000000')).rejects.toThrow(/check constraint/);
    await expect(invite(companyA, 'Mixed@Example.com', 'viewer', 'mixed-code-0000000000000')).rejects.toThrow(/check constraint/);
    await expect(invite(companyA, 'not-an-email', 'viewer', 'bad-code-000000000000000')).rejects.toThrow(/check constraint/);
  });

  it('another company cannot see, make or cancel Acme invites', async () => {
    await asUser(OWNER_B);
    expect(await rows(`select id from company_invites where company_id = $1`, [companyA])).toEqual([]);
    await expect(invite(companyA, 'sneaky@example.com', 'admin', 'sneaky-code-000000000000', OWNER_B)).rejects.toThrow(/row-level security/);
    const del = await db.query(`delete from company_invites where company_id = $1`, [companyA]);
    expect(del.affectedRows).toBe(0);
  });

  it('an invite cannot be made in someone else\'s name, or pre-accepted', async () => {
    await asUser(OWNER_A);
    await expect(invite(companyA, 'x@example.com', 'viewer', 'forged-code-000000000000', OWNER_B)).rejects.toThrow(/row-level security/);
    await expect(
      rows(
        `insert into company_invites (company_id, email, role, code_hash, created_by, expires_at, accepted_by, accepted_at)
         values ($1, 'y@example.com', 'viewer', $2, $3, now() + interval '7 days', $4, now())`,
        [companyA, sha256hex('preaccepted-code-0000000'), OWNER_A, STRANGER],
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('nobody can edit an invite (no UPDATE right)', async () => {
    await asUser(OWNER_A);
    await expect(rows(`update company_invites set role = 'admin' where company_id = $1`, [companyA])).rejects.toThrow(/permission denied/);
  });

  it('signed-out visitors can do nothing at all', async () => {
    await db.exec('reset role');
    await db.query(`select set_config('request.jwt.claim.sub', '', false)`);
    await db.exec('set role anon');
    await expect(rows(`select id from company_invites`)).rejects.toThrow(/permission denied/);
    await expect(rows(`select public.accept_company_invite('admin-code-0000000000000')`)).rejects.toThrow(/permission denied/);
  });
});

describe('accepting a team invite', () => {
  it('a login with a different email cannot accept, and the invite is not used up', async () => {
    await asUser(STRANGER);
    await expect(accept('admin-code-0000000000000')).rejects.toThrow(/wrong_email/);
    await asServer();
    const [inv] = await rows<{ accepted_at: string | null }>(`select accepted_at from company_invites where email = 'office.admin@example.com'`);
    expect(inv!.accepted_at).toBeNull();
  });

  it('the right email that was never confirmed cannot accept either', async () => {
    await asUser(OWNER_A);
    await invite(companyA, 'late@example.com', 'viewer', 'late-code-00000000000000');
    await asUser(UNCONFIRMED);
    await expect(accept('late-code-00000000000000')).rejects.toThrow(/wrong_email/);
  });

  it('the invited person joins with the invited role (email case does not matter)', async () => {
    await asUser(NEW_ADMIN);
    expect(await accept('admin-code-0000000000000')).toBe(companyA);
    const me = await rows<{ role: string }>(`select role from company_members where company_id = $1 and user_id = $2`, [companyA, NEW_ADMIN]);
    expect(me).toEqual([{ role: 'admin' }]);
    // As an admin they now see the company...
    expect((await rows<{ id: string }>(`select id from companies`)).map((c) => c.id)).toEqual([companyA]);
    // ...but not the team invites (owners only).
    expect(await rows(`select id from company_invites`)).toEqual([]);
  });

  it('a link works only once', async () => {
    await asUser(NEW_ADMIN);
    await expect(accept('admin-code-0000000000000')).rejects.toThrow(/not valid, was already used, or has expired/);
  });

  it('unknown and expired codes get the same vague message', async () => {
    await asUser(NEW_VIEWER);
    await expect(accept('never-made-code-000000000')).rejects.toThrow(/not valid, was already used, or has expired/);
    await asServer();
    await rows(`update company_invites set created_at = now() - interval '9 days', expires_at = now() - interval '1 day' where email = 'viewer@example.com'`);
    await asUser(NEW_VIEWER);
    await expect(accept('viewer-code-000000000000')).rejects.toThrow(/not valid, was already used, or has expired/);
  });

  it('a viewer who accepts is read-only', async () => {
    await asUser(OWNER_A);
    await invite(companyA, 'viewer@example.com', 'viewer', 'viewer-code-2-0000000000');
    await asUser(NEW_VIEWER);
    expect(await accept('viewer-code-2-0000000000')).toBe(companyA);
    await expect(
      rows(`insert into subjects (company_id, kind, display_name, time_zone) values ($1, 'person', 'X', 'America/Detroit')`, [companyA]),
    ).rejects.toThrow(/row-level security/);
  });

  it('being invited again keeps the role you already have', async () => {
    await asUser(OWNER_A);
    await invite(companyA, 'viewer@example.com', 'admin', 'viewer-again-00000000000');
    await asUser(NEW_VIEWER);
    await accept('viewer-again-00000000000');
    const me = await rows<{ role: string }>(`select role from company_members where company_id = $1 and user_id = $2`, [companyA, NEW_VIEWER]);
    expect(me).toEqual([{ role: 'viewer' }]);
  });
});

describe('managing members after they join', () => {
  it('admins and viewers cannot change roles or remove anyone', async () => {
    await asUser(NEW_ADMIN);
    const upd = await db.query(`update company_members set role = 'admin' where user_id = $1`, [NEW_VIEWER]);
    expect(upd.affectedRows).toBe(0);
    const del = await db.query(`delete from company_members where user_id = $1`, [NEW_VIEWER]);
    expect(del.affectedRows).toBe(0);
  });

  it('nobody can be promoted to owner', async () => {
    await asUser(OWNER_A);
    await expect(rows(`update company_members set role = 'owner' where user_id = $1`, [NEW_ADMIN])).rejects.toThrow(/owners cannot be added/);
  });

  it('the owner can switch admin <-> viewer and remove a member', async () => {
    await asUser(OWNER_A);
    await rows(`update company_members set role = 'viewer' where company_id = $1 and user_id = $2`, [companyA, NEW_ADMIN]);
    await rows(`update company_members set role = 'admin' where company_id = $1 and user_id = $2`, [companyA, NEW_ADMIN]);
    await rows(`delete from company_members where company_id = $1 and user_id = $2`, [companyA, NEW_VIEWER]);
    const left = await rows<{ user_id: string; role: string }>(`select user_id, role from company_members where company_id = $1 order by user_id`, [companyA]);
    expect(left).toEqual([
      { user_id: OWNER_A, role: 'owner' },
      { user_id: NEW_ADMIN, role: 'admin' },
    ]);
  });

  it("another company's owner cannot change or remove Acme's members", async () => {
    await asUser(OWNER_B);
    const upd = await db.query(`update company_members set role = 'viewer' where company_id = $1`, [companyA]);
    const del = await db.query(`delete from company_members where company_id = $1`, [companyA]);
    expect(upd.affectedRows).toBe(0);
    expect(del.affectedRows).toBe(0);
  });
});

describe('the team list', () => {
  it('the owner sees members with their emails', async () => {
    await asUser(OWNER_A);
    const team = await rows<{ email: string; role: string; is_me: boolean }>(`select email, role, is_me from public.list_company_members($1)`, [companyA]);
    expect(team).toEqual([
      { email: 'owner-a@example.com', role: 'owner', is_me: true },
      { email: 'Office.Admin@Example.com', role: 'admin', is_me: false },
    ]);
  });

  it('admins and other companies are refused', async () => {
    await asUser(NEW_ADMIN);
    await expect(rows(`select * from public.list_company_members($1)`, [companyA])).rejects.toThrow(/only an owner/);
    await asUser(OWNER_B);
    await expect(rows(`select * from public.list_company_members($1)`, [companyA])).rejects.toThrow(/only an owner/);
  });
});

describe('one company per login', () => {
  it('someone already in a company cannot make another one', async () => {
    await asUser(NEW_ADMIN);
    await expect(rows(`select public.create_company('Second (test)')`)).rejects.toThrow(/already_member/);
    await asUser(OWNER_A);
    await expect(rows(`select public.create_company('Second (test)')`)).rejects.toThrow(/already_member/);
  });

  it('someone in no company still can', async () => {
    await asUser(STRANGER);
    const [r] = await rows<{ id: string }>(`select public.create_company('Stranger Co (test)') as id`);
    expect(r!.id).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('daily caps on team invites', () => {
  it('3 invites per address per company per day', async () => {
    await asUser(OWNER_B);
    await invite(companyB, 'same@example.com', 'viewer', 'same-1-000000000000000000', OWNER_B);
    await invite(companyB, 'same@example.com', 'viewer', 'same-2-000000000000000000', OWNER_B);
    await invite(companyB, 'same@example.com', 'viewer', 'same-3-000000000000000000', OWNER_B);
    await expect(invite(companyB, 'same@example.com', 'viewer', 'same-4-000000000000000000', OWNER_B)).rejects.toThrow(
      /invite_limit: this address has had 3 invites/,
    );
  });

  it('cancelling invites does not reset the count (counted from the audit log)', async () => {
    await asUser(OWNER_B);
    // The 3 invites above to same@example.com are cancelled...
    await rows(`delete from company_invites where company_id = $1 and email = 'same@example.com'`, [companyB]);
    // ...but a 4th is still refused today.
    await expect(invite(companyB, 'same@example.com', 'viewer', 'same-5-000000000000000000', OWNER_B)).rejects.toThrow(
      /invite_limit: this address has had 3 invites/,
    );
  });

  it('cancelling staff (worker) invites does not reset their count either', async () => {
    await asUser(OWNER_B);
    const [p] = await rows<{ id: string }>(
      `insert into subjects (company_id, kind, display_name, time_zone) values ($1, 'person', 'Worker', 'America/Detroit') returning id`,
      [companyB],
    );
    const staffInvite = (n: number) =>
      rows(
        `insert into subject_invites (company_id, subject_id, code_hash, created_by, expires_at)
         values ($1, $2, $3, $4, now() + interval '7 days')`,
        [companyB, p!.id, sha256hex(`staff-invite-${n}-0000000000`), OWNER_B],
      );
    for (let i = 0; i < 5; i++) {
      await staffInvite(i);
      await rows(`delete from subject_invites where subject_id = $1`, [p!.id]);
    }
    await expect(staffInvite(5)).rejects.toThrow(/invite_limit: this person has had 5 invites/);
  });

  it('20 per company per day', async () => {
    await asUser(OWNER_B);
    // 3 made above; 17 more reaches 20.
    for (let i = 0; i < 17; i++) {
      await invite(companyB, `person${i}@example.com`, 'viewer', `bulk-${String(i).padStart(3, '0')}-`.padEnd(24, 'x'), OWNER_B);
    }
    await expect(invite(companyB, 'one-more@example.com', 'viewer', 'one-more-0000000000000000', OWNER_B)).rejects.toThrow(
      /invite_limit: your company has sent 20 team invites/,
    );
  });

  it('server code is not limited', async () => {
    await asServer();
    await invite(companyB, 'support@example.com', 'viewer', 'server-code-0000000000000', OWNER_B);
  });
});
