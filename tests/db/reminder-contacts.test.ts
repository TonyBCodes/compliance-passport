/**
 * reminder-contacts.test.ts — proves the reminder safety rules in
 * 20261223000000_reminder_caps_and_confirmed_contacts.sql, which the owner
 * chose on Dec 16, 2026 (US Eastern) before reminders go live.
 *
 * WHAT IS CHECKED
 *   Confirmation:
 *     - a staff member's own email, and a company login's email, start confirmed
 *     - any other address starts unconfirmed
 *     - nobody signed in can mark an address confirmed, by insert or update
 *     - changing the address starts the confirmation over
 *   Stop:
 *     - "stop" marks every contact of that company with that address
 *     - a stop cannot be undone by the company, even by deleting and re-adding
 *     - another company's contacts with the same address are not touched
 *   Daily caps (reserve_email_send):
 *     - 4 emails per address per day, counted across ALL companies
 *     - 300 per company per day
 *     - 2 "please confirm" emails per address, 25 per company, per day
 *     - 50 invite emails per company per day (20261227000000)
 *   Who may call the server functions: only the server.
 *   The app's fingerprint matches the database's.
 * Runs on an in-memory Postgres (PGlite); no live accounts are touched.
 */
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addressFingerprint } from '../../src/reminders/addresses.js';

const OWNER_A = '00000000-0000-0000-0000-0000000000a1';
const ADMIN_A = '00000000-0000-0000-0000-0000000000a2';
const OWNER_B = '00000000-0000-0000-0000-0000000000b1';

let db: PGlite;
let companyA: string;
let companyB: string;
let staffA: string;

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

/** Adds a company-wide (or record) email contact as the signed-in user; returns id and confirmed_at. */
async function addContact(company: string, address: string, extra: { subject?: string; self?: boolean } = {}) {
  const [c] = await rows<{ id: string; confirmed_at: Date | null; opted_out_at: Date | null }>(
    `insert into notification_contacts (company_id, subject_id, channel, address, is_subject_self)
     values ($1, $2, 'email', $3, $4) returning id, confirmed_at, opted_out_at`,
    [company, extra.subject ?? null, address, extra.self ?? false],
  );
  return c!;
}

/** Reads one contact as the server. */
async function contact(id: string) {
  await asServer();
  const [c] = await rows<{ confirmed_at: Date | null; opted_out_at: Date | null; address: string }>(
    `select confirmed_at, opted_out_at, address from notification_contacts where id = $1`,
    [id],
  );
  return c!;
}

/** Asks the caps as the server; returns the one-word answer. */
async function reserve(company: string, address: string, kind: 'reminder' | 'contact_confirm' | 'invite' = 'reminder'): Promise<string> {
  await asServer();
  const [r] = await rows<{ v: string }>(`select public.reserve_email_send($1, $2, $3) as v`, [company, address, kind]);
  return r!.v;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(await readFile('tests/db/supabase-shim.sql', 'utf8'));
  for (const file of (await readdir('supabase/migrations')).filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec(await readFile(`supabase/migrations/${file}`, 'utf8'));
  }
  await asServer();
  await rows(`insert into auth.users (id, email) values ($1, 'owner@acme.test'), ($2, 'Admin@Acme.test'), ($3, 'owner@birch.test')`, [
    OWNER_A,
    ADMIN_A,
    OWNER_B,
  ]);

  await asUser(OWNER_A);
  [{ id: companyA }] = (await rows<{ id: string }>(`select public.create_company('Acme (test)') as id`)) as [{ id: string }];
  // Since 20261224000000 people join only by accepting an invite, so the
  // test adds this member as the server would (the invite flow has its own tests).
  await asServer();
  await rows(`insert into company_members (company_id, user_id, role) values ($1, $2, 'admin')`, [companyA, ADMIN_A]);
  await asUser(OWNER_A);
  [{ id: staffA }] = (await rows<{ id: string }>(
    `insert into subjects (company_id, kind, display_name, time_zone) values ($1, 'person', 'Jane D.', 'America/Detroit') returning id`,
    [companyA],
  )) as [{ id: string }];

  await asUser(OWNER_B);
  [{ id: companyB }] = (await rows<{ id: string }>(`select public.create_company('Birch (test)') as id`)) as [{ id: string }];
});

afterAll(async () => {
  await db?.close();
});

describe('which new addresses start confirmed', () => {
  it("a staff member's own email starts confirmed", async () => {
    await asUser(OWNER_A);
    const c = await addContact(companyA, 'jane@example.com', { subject: staffA, self: true });
    expect(c.confirmed_at).not.toBeNull();
  });

  it("a company login's email starts confirmed (any capitals)", async () => {
    await asUser(OWNER_A);
    const c = await addContact(companyA, 'admin@acme.test');
    expect(c.confirmed_at).not.toBeNull();
  });

  it("any other address waits for its owner to confirm, even another company's login", async () => {
    await asUser(OWNER_A);
    expect((await addContact(companyA, 'stranger@example.com')).confirmed_at).toBeNull();
    expect((await addContact(companyA, 'owner@birch.test')).confirmed_at).toBeNull();
  });

  it('nobody signed in can mark an address confirmed', async () => {
    await asUser(OWNER_A);
    const [c] = await rows<{ id: string; confirmed_at: Date | null }>(
      `insert into notification_contacts (company_id, channel, address, confirmed_at) values ($1, 'email', 'sneaky@example.com', now())
       returning id, confirmed_at`,
      [companyA],
    );
    expect(c!.confirmed_at).toBeNull();
    await asUser(OWNER_A);
    await rows(`update notification_contacts set confirmed_at = now() where id = $1`, [c!.id]);
    expect((await contact(c!.id)).confirmed_at).toBeNull();
  });

  it('changing a confirmed address starts the confirmation over', async () => {
    await asUser(OWNER_A);
    const c = await addContact(companyA, 'owner@acme.test');
    expect(c.confirmed_at).not.toBeNull();
    await asUser(OWNER_A);
    await rows(`update notification_contacts set address = 'elsewhere@example.com' where id = $1`, [c.id]);
    expect((await contact(c.id)).confirmed_at).toBeNull();
  });

  it('the server confirms when the owner of the address clicks the link', async () => {
    await asUser(OWNER_A);
    const c = await addContact(companyA, 'clicker@example.com');
    await asServer();
    const [r] = await rows<{ ok: boolean }>(`select public.confirm_contact($1) as ok`, [c.id]);
    expect(r!.ok).toBe(true);
    expect((await contact(c.id)).confirmed_at).not.toBeNull();
  });
});

describe('stopping reminders', () => {
  it('stops every contact of the company with that address, and only that company', async () => {
    await asUser(OWNER_A);
    const one = await addContact(companyA, 'leaver@example.com');
    const two = await addContact(companyA, 'LEAVER@example.com', { subject: staffA });
    await asUser(OWNER_B);
    const other = await addContact(companyB, 'leaver@example.com');

    await asServer();
    await rows(`select public.stop_contact_emails($1, 'stopped')`, [one.id]);
    expect((await contact(one.id)).opted_out_at).not.toBeNull();
    expect((await contact(two.id)).opted_out_at).not.toBeNull();
    expect((await contact(other.id)).opted_out_at).toBeNull();

    // The company cannot undo it...
    await asUser(OWNER_A);
    await rows(`update notification_contacts set opted_out_at = null where id = $1`, [one.id]);
    expect((await contact(one.id)).opted_out_at).not.toBeNull();
    // ...not even by deleting the contact and adding it again.
    await asUser(OWNER_A);
    await rows(`delete from notification_contacts where id = $1`, [one.id]);
    const again = await addContact(companyA, 'leaver@example.com');
    expect(again.opted_out_at).not.toBeNull();

    // And a stopped address cannot be confirmed or emailed.
    await asServer();
    const [r] = await rows<{ ok: boolean }>(`select public.confirm_contact($1) as ok`, [again.id]);
    expect(r!.ok).toBe(false);
    expect(await reserve(companyA, 'leaver@example.com')).toBe('stopped');
    expect(await reserve(companyB, 'leaver@example.com')).toBe('ok');
  });
});

describe('daily caps', () => {
  it('allows 4 emails per address per day, counted across companies', async () => {
    expect(await reserve(companyA, 'busy@example.com')).toBe('ok');
    expect(await reserve(companyA, 'busy@example.com')).toBe('ok');
    expect(await reserve(companyB, 'Busy@Example.com')).toBe('ok');
    expect(await reserve(companyB, 'busy@example.com')).toBe('ok');
    expect(await reserve(companyB, 'busy@example.com')).toBe('address_limit');
    expect(await reserve(companyA, 'busy@example.com')).toBe('address_limit');
  });

  it('counts from the last 24 hours only', async () => {
    await asServer();
    await rows(`update email_sends set created_at = now() - interval '25 hours' where address_hash = $1`, [addressFingerprint('busy@example.com')]);
    expect(await reserve(companyA, 'busy@example.com')).toBe('ok');
  });

  it('allows 2 "please confirm" emails per address and 25 per company per day', async () => {
    expect(await reserve(companyA, 'new@example.com', 'contact_confirm')).toBe('ok');
    expect(await reserve(companyA, 'new@example.com', 'contact_confirm')).toBe('ok');
    expect(await reserve(companyA, 'new@example.com', 'contact_confirm')).toBe('confirm_address_limit');
    for (let i = 0; i < 23; i++) expect(await reserve(companyA, `n${i}@example.com`, 'contact_confirm')).toBe('ok');
    expect(await reserve(companyA, 'one-more@example.com', 'contact_confirm')).toBe('confirm_company_limit');
    // Ordinary reminders still flow.
    expect(await reserve(companyA, 'one-more@example.com', 'reminder')).toBe('ok');
  });

  // Security audit, Dec 18, 2026 (US Eastern), migration 20261227000000:
  // staff and team invite emails are counted too, so free sign-ups can't
  // use invites to send unlimited email from our domain.
  it('allows 50 invite emails per company per day, and counts them per address too', async () => {
    for (let i = 0; i < 50; i++) expect(await reserve(companyA, `inv${i}@example.com`, 'invite')).toBe('ok');
    expect(await reserve(companyA, 'inv-extra@example.com', 'invite')).toBe('invite_company_limit');
    // Other kinds of email still flow for that company.
    expect(await reserve(companyA, 'inv-extra@example.com', 'reminder')).toBe('ok');
    // The 4-a-day limit per address applies to invites as well.
    for (let i = 0; i < 4; i++) expect(await reserve(companyB, 'invitee@example.com', 'invite')).toBe('ok');
    expect(await reserve(companyB, 'invitee@example.com', 'invite')).toBe('address_limit');
  });

  it('never sends an invite to an address that asked the company to stop', async () => {
    await asServer();
    await rows(`insert into email_suppressions (company_id, address_hash, reason) values ($1, app.email_fingerprint('no-thanks@example.com'), 'stopped')`, [companyB]);
    expect(await reserve(companyB, 'no-thanks@example.com', 'invite')).toBe('stopped');
  });

  it('allows 300 emails per company per day', async () => {
    await asServer();
    await rows(
      `insert into email_sends (company_id, address_hash, kind)
       select $1, app.email_fingerprint('bulk' || g || '@example.com'), 'reminder' from generate_series(1, 300) g`,
      [companyB],
    );
    expect(await reserve(companyB, 'fresh@example.com')).toBe('company_limit');
    expect(await reserve(companyA, 'fresh@example.com')).toBe('ok');
  });

  it('stores fingerprints, never addresses', async () => {
    await asServer();
    const found = await rows(`select 1 from email_sends where address_hash like '%@%'`);
    expect(found).toEqual([]);
  });
});

describe('who may use the server functions', () => {
  it('signed-in people cannot reserve sends, confirm or stop', async () => {
    await asUser(OWNER_A);
    await expect(rows(`select public.reserve_email_send($1, 'x@example.com', 'reminder')`, [companyA])).rejects.toThrow(/permission denied/);
    await expect(rows(`select public.confirm_contact(gen_random_uuid())`)).rejects.toThrow(/permission denied/);
    await expect(rows(`select public.stop_contact_emails(gen_random_uuid(), 'stopped')`)).rejects.toThrow(/permission denied/);
  });
});

describe('the fingerprint', () => {
  it("the app's fingerprint is the same as the database's", async () => {
    await asServer();
    const [r] = await rows<{ fp: string }>(`select app.email_fingerprint('  Jane.Doe@Example.COM ') as fp`);
    expect(r!.fp).toBe(addressFingerprint('jane.doe@example.com'));
  });
});
