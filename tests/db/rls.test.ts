/**
 * rls.test.ts — proves that one company can never read or change another
 * company's data (house rule 4, security baseline "Tenant isolation").
 *
 * HOW IT WORKS
 *   It starts an in-memory Postgres (PGlite, no network, no real data),
 *   loads a small Supabase stand-in (supabase-shim.sql) and then our real
 *   migration. Two made-up companies, "Acme" and "Birch", each get a user
 *   and some data. The tests then sign in as one and try to see and change
 *   the other's rows.
 *
 * WHY THE CATALOG TEST MATTERS
 *   The last test asks Postgres for every table with a company_id column and
 *   fails if any lacks RLS or is missing from TENANT_TABLES below. So when
 *   someone adds a new customer table later, the tests force them to add it
 *   here, and it gets the same cross-company checks automatically.
 */
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/** Every table holding customer data. The catalog test keeps this complete. */
const TENANT_TABLES = [
  'company_members',
  'company_rule_packs',
  'subjects',
  'subject_links',
  'subject_events',
  'credentials',
  'evaluation_results',
  'audit_log',
  // Phase 2 (20261216000000_documents_and_reminders.sql)
  'documents',
  'document_extractions',
  'notification_contacts',
  'reminder_deliveries',
  'document_access_log',
  // Dashboard (20261218000000_dashboard_invites_and_self_view.sql)
  'subject_invites',
  // Duplicate checks (20261221000000_company_details_and_duplicate_keys.sql)
  'subject_unique_keys',
  // Team invites (20261224000000_company_member_invites.sql)
  'company_invites',
] as const;

/**
 * Tables that hold a company_id but are for our server ALONE: nobody signed
 * in may read them, not even the company's own owner. Each is checked below
 * to show nothing at all to a signed-in owner, a viewer or a visitor.
 */
const SERVER_ONLY_TABLES = [
  // Reminder caps and stop list (20261223000000_reminder_caps_and_confirmed_contacts.sql)
  'email_sends',
  'email_suppressions',
] as const;

// Fixed ids make failures easy to read.
const USER_A = '00000000-0000-0000-0000-00000000000a';
const USER_B = '00000000-0000-0000-0000-00000000000b';
const VIEWER_A = '00000000-0000-0000-0000-0000000000a2';
const HASH = 'a'.repeat(64);

let db: PGlite;
let companyA: string;
let companyB: string;
let subjectB: string; // one of Birch's subjects, used in attack attempts

/** Switch to the database superuser (setup work, like the Supabase server). */
async function asAdmin() {
  await db.exec('reset role');
}

/** Sign in as a user: set who auth.uid() returns, then drop to "authenticated". */
async function asUser(userId: string) {
  await db.exec('reset role');
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [userId]);
  await db.exec('set role authenticated');
}

/** Sign out: the "anon" role with no user id. */
async function asAnon() {
  await db.exec('reset role');
  await db.query(`select set_config('request.jwt.claim.sub', '', false)`);
  await db.exec('set role anon');
}

/** Runs one query and returns its rows. */
async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query<T>(sql, params)).rows;
}

/** Adds a little data for one company, signed in as its owner. */
async function seedCompany(userId: string, name: string): Promise<{ company: string; subject: string }> {
  await asUser(userId);
  const [{ id: company }] = await rows<{ id: string }>(`select public.create_company($1) as id`, [name]) as [{ id: string }];
  const [person] = await rows<{ id: string }>(
    `insert into subjects (company_id, kind, display_name, attributes, time_zone)
     values ($1, 'person', 'Test Worker', '{"roles":["direct_care_staff"]}', 'America/Detroit') returning id`,
    [company],
  );
  const [home] = await rows<{ id: string }>(
    `insert into subjects (company_id, kind, display_name, attributes, time_zone)
     values ($1, 'home', 'Test Home', '{"specially_certified":true}', 'America/Detroit') returning id`,
    [company],
  );
  await rows(`insert into subject_links (company_id, from_subject_id, to_subject_id, link_type) values ($1, $2, $3, 'works_at')`, [company, person!.id, home!.id]);
  await rows(`insert into subject_events (company_id, subject_id, event_type, occurred_on, time_zone) values ($1, $2, 'hire', '2026-01-05', 'America/Detroit')`, [company, person!.id]);
  const [cred] = await rows<{ id: string }>(
    `insert into credentials (company_id, subject_id, credential_type, issued_on, expires_on, issuer_time_zone, source_id, verification_level, review_status)
     values ($1, $2, 'mi-afc.dcs.cpr', '2026-01-02', '2028-01-31', 'America/Detroit', 'uploaded_certificate', 3, 'verified') returning id`,
    [company, person!.id],
  );
  await rows(`insert into company_rule_packs (company_id, pack_id) values ($1, 'us-mi-afc')`, [company]);
  await rows(
    `insert into evaluation_results (company_id, subject_id, requirement_id, status, credential_id, pack_id, pack_version, pack_hash, as_of)
     values ($1, $2, 'mi-afc.dcs.cpr', 'met', $3, 'us-mi-afc', '0.3.0-draft', $4, '2026-12-15')`,
    [company, person!.id, cred!.id, HASH],
  );
  // Dashboard: an invite link for the worker (only its fingerprint is stored).
  await rows(
    `insert into subject_invites (company_id, subject_id, code_hash, created_by, expires_at)
     values ($1, $2, $3, $4, now() + interval '7 days')`,
    [company, person!.id, (name.startsWith('Acme') ? 'c' : 'd').repeat(64), userId],
  );
  // Team invite: the owner invites a viewer (only the code's fingerprint is stored).
  await rows(
    `insert into company_invites (company_id, email, role, code_hash, created_by, expires_at)
     values ($1, 'office@example.com', 'viewer', $2, $3, now() + interval '7 days')`,
    [company, (name.startsWith('Acme') ? '1' : '2').repeat(64), userId],
  );
  // Duplicate checks: a fingerprint of the worker's record (made-up hash).
  await rows(`select public.set_subject_keys($1, $2::jsonb)`, [
    person!.id,
    JSON.stringify([{ key_name: 'test:person:x', scope: 'company', value_hash: (name.startsWith('Acme') ? 'e' : 'f').repeat(64) }]),
  ]);
  // Phase 2: a reminder contact (added by the owner through RLS)...
  const [contact] = await rows<{ id: string }>(
    `insert into notification_contacts (company_id, channel, address) values ($1, 'email', 'office@example.com') returning id`,
    [company],
  );
  // ...and an upload, its extraction and a reminder delivery, which only
  // the server (service role) writes.
  await asAdmin();
  const [doc] = await rows<{ id: string }>(
    `insert into documents (company_id, subject_id, uploaded_by, status, media_type, size_bytes, storage_path, encryption_key_version)
     values ($1, $2, $3, 'awaiting_review', 'application/pdf', 1234, 'x/y', 1) returning id`,
    [company, person!.id, userId],
  );
  await rows(
    `insert into document_extractions (company_id, document_id, outcome, model, credential_type, expires_on)
     values ($1, $2, 'read', 'test-model', 'mi-afc.dcs.cpr', '2028-01-31')`,
    [company, doc!.id],
  );
  await rows(
    `insert into reminder_deliveries (company_id, subject_id, contact_id, requirement_id, lapse_on, days_before, channel, status, scheduled_for)
     values ($1, $2, $3, 'mi-afc.dcs.cpr', '2028-02-01', 30, 'email', 'sent', '2028-01-02T14:30:00Z')`,
    [company, person!.id, contact!.id],
  );
  await rows(`insert into document_access_log (company_id, document_id, user_id, action) values ($1, $2, $3, 'view')`, [
    company,
    doc!.id,
    userId,
  ]);
  // Reminder caps and stop list: written only by the server's functions.
  await rows(`select public.reserve_email_send($1, 'office@example.com', 'reminder')`, [company]);
  await rows(`select public.stop_contact_emails($1, 'stopped')`, [contact!.id]);
  return { company: company!, subject: person!.id };
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(await readFile('tests/db/supabase-shim.sql', 'utf8'));
  // Every migration, oldest first (file names start with a timestamp), so
  // new tables are covered automatically.
  for (const file of (await readdir('supabase/migrations')).filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec(await readFile(`supabase/migrations/${file}`, 'utf8'));
  }

  // Server-side setup: users exist in auth, and one pack version is registered.
  await asAdmin();
  await rows(`insert into auth.users (id) values ($1), ($2), ($3)`, [USER_A, USER_B, VIEWER_A]);
  await rows(`insert into rule_pack_versions (pack_id, version, content_hash, status) values ('us-mi-afc', '0.3.0-draft', $1, 'draft')`, [HASH]);

  ({ company: companyA } = await seedCompany(USER_A, 'Acme Care (test)'));
  ({ company: companyB, subject: subjectB } = await seedCompany(USER_B, 'Birch Homes (test)'));

  // Acme gets a read-only viewer. Since 20261224000000 people join only by
  // accepting an invite, so the test adds the row as the server would.
  await asAdmin();
  await rows(`insert into company_members (company_id, user_id, role) values ($1, $2, 'viewer')`, [companyA, VIEWER_A]);
});

afterAll(async () => {
  await db?.close();
});

describe('row-level security: one company cannot see another', () => {
  it('a user sees only their own company', async () => {
    await asUser(USER_A);
    const companies = await rows<{ id: string }>(`select id from companies`);
    expect(companies.map((c) => c.id)).toEqual([companyA]);
  });

  for (const table of TENANT_TABLES) {
    it(`${table}: Acme sees its own rows and none of Birch's`, async () => {
      await asUser(USER_A);
      const mine = await rows<{ n: number }>(`select count(*)::int as n from ${table} where company_id = $1`, [companyA]);
      const theirs = await rows<{ n: number }>(`select count(*)::int as n from ${table} where company_id = $1`, [companyB]);
      expect(mine[0]!.n).toBeGreaterThan(0);
      expect(theirs[0]!.n).toBe(0);
    });
  }

  for (const table of SERVER_ONLY_TABLES) {
    it(`${table}: holds rows, but no owner, viewer or visitor can read or write any`, async () => {
      await asAdmin();
      const all = await rows<{ n: number }>(`select count(*)::int as n from ${table}`);
      expect(all[0]!.n).toBeGreaterThan(0);
      for (const who of [USER_A, VIEWER_A]) {
        await asUser(who);
        await expect(rows(`select count(*) from ${table}`)).rejects.toThrow(/permission denied/);
        await expect(rows(`delete from ${table}`)).rejects.toThrow(/permission denied/);
      }
      await asAnon();
      await expect(rows(`select count(*) from ${table}`)).rejects.toThrow(/permission denied/);
    });
  }

  it('Acme cannot add rows to Birch', async () => {
    await asUser(USER_A);
    await expect(
      rows(`insert into subjects (company_id, kind, display_name) values ($1, 'person', 'Intruder')`, [companyB]),
    ).rejects.toThrow(/row-level security/);
    await expect(
      rows(`insert into company_members (company_id, user_id, role) values ($1, $2, 'owner')`, [companyB, USER_A]),
    ).rejects.toThrow(/permission denied/); // nobody signed in may insert members since 20261224000000
  });

  it("Acme's changes to Birch's rows affect nothing", async () => {
    await asUser(USER_A);
    for (const table of ['subjects', 'credentials', 'subject_events', 'subject_links', 'company_rule_packs', 'notification_contacts'] as const) {
      const upd = await db.query(`update ${table} set company_id = company_id where company_id = $1`, [companyB]);
      const del = await db.query(`delete from ${table} where company_id = $1`, [companyB]);
      expect(upd.affectedRows, `update on ${table}`).toBe(0);
      expect(del.affectedRows, `delete on ${table}`).toBe(0);
    }
    // And Birch's data is all still there.
    await asUser(USER_B);
    const left = await rows<{ n: number }>(`select count(*)::int as n from credentials`);
    expect(left[0]!.n).toBe(1);
  });

  it("Acme cannot link its own data to Birch's subjects", async () => {
    await asUser(USER_A);
    const [mine] = await rows<{ id: string }>(`select id from subjects where company_id = $1 limit 1`, [companyA]);
    // Claiming Birch's subject under Acme's company_id breaks the composite
    // foreign key: the subject does not exist in Acme.
    await expect(
      rows(`insert into subject_links (company_id, from_subject_id, to_subject_id, link_type) values ($1, $2, $3, 'works_at')`, [companyA, mine!.id, subjectB]),
    ).rejects.toThrow();
    await expect(
      rows(`insert into credentials (company_id, subject_id, credential_type, issuer_time_zone) values ($1, $2, 'x', 'America/Detroit')`, [companyA, subjectB]),
    ).rejects.toThrow();
  });

  it('a viewer can read but not change', async () => {
    await asUser(VIEWER_A);
    const seen = await rows<{ n: number }>(`select count(*)::int as n from credentials`);
    expect(seen[0]!.n).toBe(1);
    await expect(
      rows(`insert into subjects (company_id, kind, display_name) values ($1, 'person', 'Nope')`, [companyA]),
    ).rejects.toThrow(/row-level security/);
    const del = await db.query(`delete from credentials where company_id = $1`, [companyA]);
    expect(del.affectedRows).toBe(0);
    // Viewers cannot read the audit log either (owners and admins only).
    const audit = await rows<{ n: number }>(`select count(*)::int as n from audit_log`);
    expect(audit[0]!.n).toBe(0);
  });

  it("only an owner can rename their company, and never another company", async () => {
    // Acme's owner renames Acme: allowed (companies_update uses app.is_owner).
    await asUser(USER_A);
    const own = await db.query(`update companies set name = 'Acme Care Renamed (test)' where id = $1`, [companyA]);
    expect(own.affectedRows).toBe(1);

    // Acme's owner tries to rename Birch: row-level security matches nothing.
    const other = await db.query(`update companies set name = 'Hacked' where id = $1`, [companyB]);
    expect(other.affectedRows).toBe(0);

    // Acme's viewer tries to rename Acme: also nothing.
    await asUser(VIEWER_A);
    const viewer = await db.query(`update companies set name = 'Viewer was here' where id = $1`, [companyA]);
    expect(viewer.affectedRows).toBe(0);

    // Check the names as the server would see them, then put Acme's back.
    await asAdmin();
    const names = await rows<{ id: string; name: string }>(`select id, name from companies order by name`);
    expect(names.find((c) => c.id === companyA)!.name).toBe('Acme Care Renamed (test)');
    expect(names.find((c) => c.id === companyB)!.name).toBe('Birch Homes (test)');
    await rows(`update companies set name = 'Acme Care (test)' where id = $1`, [companyA]);
  });

  it('a signed-out visitor sees nothing', async () => {
    await asAnon();
    await expect(rows(`select * from subjects`)).rejects.toThrow(/permission denied/);
    await expect(rows(`select * from companies`)).rejects.toThrow(/permission denied/);
  });
});

describe('integrity and data minimization', () => {
  it('the audit log records changes and can never be edited, even by the server', async () => {
    await asUser(USER_A);
    const log = await rows<{ table_name: string; actor_user_id: string }>(
      `select table_name, actor_user_id from audit_log where table_name = 'credentials'`,
    );
    expect(log.length).toBeGreaterThan(0);
    expect(log[0]!.actor_user_id).toBe(USER_A);

    await asAdmin();
    await expect(rows(`update audit_log set action = 'delete'`)).rejects.toThrow(/append-only/);
    await expect(rows(`delete from audit_log`)).rejects.toThrow(/append-only/);
    await expect(rows(`delete from evaluation_results`)).rejects.toThrow(/append-only/);
  });

  it('refuses obviously sensitive identifiers in subject attributes', async () => {
    await asUser(USER_A);
    await expect(
      rows(`insert into subjects (company_id, kind, display_name, attributes) values ($1, 'person', 'X', '{"ssn":"000-00-0000"}')`, [companyA]),
    ).rejects.toThrow(/check constraint/);
  });

  it('has no columns for data we promised never to hold', async () => {
    await asAdmin();
    const cols = await rows<{ column_name: string }>(
      `select column_name from information_schema.columns where table_schema = 'public'`,
    );
    const forbidden = /ssn|social_security|bank|card_number|license_number|date_of_birth|diagnos|patient|report_text|image/;
    expect(cols.map((c) => c.column_name).filter((c) => forbidden.test(c))).toEqual([]);
  });
});

describe('the schema follows the house rules', () => {
  it('every table with a company_id has RLS on and is covered by these tests', async () => {
    await asAdmin();
    const tables = await rows<{ table_name: string; rls: boolean }>(`
      select c.relname as table_name, c.relrowsecurity as rls
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'
        and exists (select 1 from information_schema.columns col
                    where col.table_schema = 'public' and col.table_name = c.relname
                      and col.column_name = 'company_id')`);
    for (const t of tables) {
      expect(t.rls, `RLS is off on ${t.table_name}`).toBe(true);
      expect([...TENANT_TABLES, ...SERVER_ONLY_TABLES] as readonly string[], `${t.table_name} is not in TENANT_TABLES or SERVER_ONLY_TABLES`).toContain(t.table_name);
    }
  });

  it('every public table and column has a plain-English comment (house rule 2)', async () => {
    await asAdmin();
    const missingTables = await rows<{ name: string }>(`
      select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and obj_description(c.oid, 'pg_class') is null`);
    const missingColumns = await rows<{ name: string }>(`
      select c.relname || '.' || a.attname as name
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      where n.nspname = 'public' and c.relkind = 'r' and col_description(c.oid, a.attnum) is null`);
    expect(missingTables.map((r) => r.name)).toEqual([]);
    expect(missingColumns.map((r) => r.name)).toEqual([]);
  });
});
