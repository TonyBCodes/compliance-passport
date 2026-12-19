/**
 * reminders.ts — plugs the daily reminder job (../src/reminders) into the
 * live services: Supabase for the records, Resend for email.
 *
 * WHAT IS IN HERE
 *   - reminderSetup()            which settings are missing (names only)
 *   - SupabaseReminderRepository  the job's database calls (see run.ts)
 *   - sendContactConfirmation()   the "please confirm" email for a new address
 *   - loadContactForLink()        checks a confirm/stop link against the database
 *   - reserveInviteEmail()        counts a staff or team invite email against
 *                                 the daily caps before it is sent
 *
 * WHY THE SERVER KEY
 *   The job runs with nobody signed in: it reads every company's records to
 *   work out what is due. It uses the server (service role) key, which
 *   skips row-level security, and it only ever READS records; the only
 *   things it writes are the delivery log and the send counts, through the
 *   database's own functions. The key is an environment secret (house rule 6).
 *
 * SETTINGS (Vercel environment variables, Production only)
 *   SUPABASE_SECRET_KEY     server key (already used by uploads)
 *   RESEND_API_KEY, RESEND_FROM   already set for invite emails
 *   REMINDER_LINK_SECRET    at least 32 random characters; signs the links in
 *                           reminder, confirm and stop emails
 *   NEXT_PUBLIC_SITE_URL    e.g. https://docredi.com, for links in emails
 *   CRON_SECRET             Vercel sends it with each scheduled run; the job
 *                           refuses any call without it
 *   REMINDERS_ENABLED       must be "true" for the job to send anything: an
 *                           off switch that needs no code change
 */
import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadCompanyPolicy, todayIn, type CompanyPolicy, type LoadedPack } from '@engine/index';
import { shortFingerprint } from '@engine-src/reminders/addresses';
import { signContactLink, verifyContactLink, type ContactLinkKind } from '@engine-src/reminders/links';
import { composeConfirmEmail } from '@engine-src/reminders/messages';
import { reminderKey, type ReminderContact } from '@engine-src/reminders/plan';
import type { DeliveryRecord, ReminderBatch, ReminderRepository, ReserveResult } from '@engine-src/reminders/run';
import { getBrand } from '@/config/brand';
import { getPack } from '@/lib/engine';
import { factsFor, subjectZone, type CredentialRow, type EventRow, type LinkRow, type SubjectRow } from '@/lib/data/compliance';
import { serverClient } from '@/lib/server/documents';
import { emailSender } from '@/lib/server/email';
import { getSupabaseEnv } from '@/lib/supabase/config';

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/** What is set up for reminders, and what is missing (names only, never values). */
export interface ReminderSetup {
  /** True when every setting needed to send is present. */
  ready: boolean;
  missing: string[];
  /** True only when REMINDERS_ENABLED is "true". */
  enabled: boolean;
}

/**
 * reminderSetup — takes nothing, returns which reminder settings are
 * present. Never reads out a secret's value.
 */
export function reminderSetup(env: NodeJS.ProcessEnv = process.env): ReminderSetup {
  const missing: string[] = [];
  if (!getSupabaseEnv()) missing.push('NEXT_PUBLIC_SUPABASE_URL');
  if (!(env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY)) missing.push('SUPABASE_SECRET_KEY');
  if (!env.RESEND_API_KEY) missing.push('RESEND_API_KEY');
  if (!env.RESEND_FROM) missing.push('RESEND_FROM');
  if (!env.REMINDER_LINK_SECRET || env.REMINDER_LINK_SECRET.length < 32) missing.push('REMINDER_LINK_SECRET');
  if (!env.NEXT_PUBLIC_SITE_URL) missing.push('NEXT_PUBLIC_SITE_URL');
  return { ready: missing.length === 0, missing, enabled: env.REMINDERS_ENABLED === 'true' };
}

/** linkSettings — the link secret and the site's address (no trailing slash). */
export function linkSettings(env: NodeJS.ProcessEnv = process.env): { secret: string; baseUrl: string } | null {
  const secret = env.REMINDER_LINK_SECRET;
  const base = env.NEXT_PUBLIC_SITE_URL;
  if (!secret || secret.length < 32 || !base) return null;
  return { secret, baseUrl: base.replace(/\/$/, '') };
}

// ---------------------------------------------------------------------------
// Reading every row, past Supabase's 1,000-row page limit
// ---------------------------------------------------------------------------

/** How many rows to ask for at a time (Supabase returns at most 1,000). */
const PAGE = 1000;

/**
 * selectAll — takes the server connection, a table, the columns and a
 * company id, returns every row of that company, page by page (ordered by
 * id so no row is skipped or read twice). Throws on a database error.
 */
async function selectAll<T>(db: SupabaseClient, table: string, columns: string, companyId: string): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db.from(table).select(columns).eq('company_id', companyId).order('id').range(from, from + PAGE - 1);
    if (error) throw new Error(`Could not read ${table}: ${error.message}`);
    out.push(...((data ?? []) as T[]));
    if (!data || data.length < PAGE) return out;
  }
}

/** A notification_contacts row as read here. */
interface ContactRow {
  id: string;
  subject_id: string | null;
  channel: 'email' | 'sms';
  address: string;
  time_zone: string | null;
  sms_consent_at: string | null;
  opted_out_at: string | null;
  confirmed_at: string | null;
}

/** toDate — a database timestamp (or null) as a Date (or null). */
const toDate = (v: string | null): Date | null => (v ? new Date(v) : null);

// ---------------------------------------------------------------------------
// The job's database calls
// ---------------------------------------------------------------------------

/**
 * SupabaseReminderRepository — the reminder job's database calls (the
 * ReminderRepository interface in src/reminders/run.ts), using the server
 * connection.
 */
export class SupabaseReminderRepository implements ReminderRepository {
  constructor(private readonly db: SupabaseClient) {}

  /**
   * listBatches — every live record of every company that has a rule pack
   * turned on, with its facts for the engine and who should hear about it.
   * Records with nobody to tell are left out early.
   */
  async listBatches(): Promise<ReminderBatch[]> {
    const { data: packs, error } = await this.db.from('company_rule_packs').select('company_id, pack_id, policy, enabled_at').order('enabled_at');
    if (error) throw new Error(`Could not read company_rule_packs: ${error.message}`);

    // One pack per company: the first one turned on (as the dashboard does).
    const chosen = new Map<string, { pack: LoadedPack; policy: CompanyPolicy | undefined }>();
    for (const row of packs ?? []) {
      if (chosen.has(row.company_id)) continue;
      const pack = getPack(row.pack_id as string);
      if (!pack) continue;
      const raw = row.policy as Record<string, unknown> | null;
      chosen.set(row.company_id, { pack, policy: raw && Object.keys(raw).length > 0 ? loadCompanyPolicy(raw, pack) : undefined });
    }

    const batches: ReminderBatch[] = [];
    for (const [companyId, { pack, policy }] of chosen) {
      const contacts = await selectAll<ContactRow>(
        this.db,
        'notification_contacts',
        'id, subject_id, channel, address, time_zone, sms_consent_at, opted_out_at, confirmed_at',
        companyId,
      );
      // Nobody to tell at this company: skip reading its records at all.
      if (contacts.length === 0) continue;

      const { data: company } = await this.db.from('companies').select('name').eq('id', companyId).maybeSingle();
      const [subjects, links, events, credentials] = await Promise.all([
        selectAll<SubjectRow>(this.db, 'subjects', 'id, company_id, kind, display_name, attributes, time_zone, archived_at, account_user_id, created_at', companyId),
        selectAll<LinkRow>(this.db, 'subject_links', 'id, from_subject_id, to_subject_id, link_type, starts_on, ends_on', companyId),
        selectAll<EventRow>(this.db, 'subject_events', 'id, subject_id, event_type, occurred_on, time_zone', companyId),
        selectAll<CredentialRow>(
          this.db,
          'credentials',
          'id, subject_id, credential_type, issuer_name, issued_on, expires_on, issuer_time_zone, source_id, verification_level, review_status, replaced_by, created_at',
          companyId,
        ),
      ]);
      const records = { pack, subjects, links, events, credentials };

      for (const subject of subjects) {
        if (subject.archived_at) continue;
        const own = contacts.filter((c) => c.subject_id === null || c.subject_id === subject.id);
        if (own.length === 0) continue;
        const zone = subjectZone(records, subject);
        batches.push({
          subject: { company_id: companyId, subject_id: subject.id, display_name: subject.display_name, time_zone: zone },
          company_name: (company?.name as string | undefined) ?? 'your company',
          pack,
          policy,
          facts: factsFor(records, subject, todayIn(zone)),
          contacts: own.map(
            (c): ReminderContact => ({
              id: c.id,
              channel: c.channel,
              address: c.address,
              time_zone: c.time_zone,
              sms_consent_at: toDate(c.sms_consent_at),
              opted_out_at: toDate(c.opted_out_at),
              confirmed_at: toDate(c.confirmed_at),
            }),
          ),
        });
      }
    }
    return batches;
  }

  /** sentKeys — the keys of reminders already sent about one record. */
  async sentKeys(subjectId: string): Promise<Set<string>> {
    const keys = new Set<string>();
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await this.db
        .from('reminder_deliveries')
        .select('id, contact_id, subject_id, requirement_id, lapse_on, days_before')
        .eq('subject_id', subjectId)
        .eq('status', 'sent')
        .order('id')
        .range(from, from + PAGE - 1);
      if (error) throw new Error(`Could not read reminder_deliveries: ${error.message}`);
      for (const d of data ?? []) keys.add(reminderKey(d.contact_id, d.subject_id, d.requirement_id, d.lapse_on, d.days_before));
      if (!data || data.length < PAGE) return keys;
    }
  }

  /**
   * recordDelivery — saves one row of reminder_deliveries. A "sent" row
   * that already exists (two runs overlapping) is not an error: the
   * database's unique index already remembers it.
   */
  async recordDelivery(d: DeliveryRecord): Promise<void> {
    const { error } = await this.db.from('reminder_deliveries').insert({ ...d, scheduled_for: d.scheduled_for.toISOString() });
    if (error && !/duplicate key/i.test(error.message)) throw new Error(`Could not record a reminder: ${error.message}`);
  }

  /** reserveSend — asks the database's daily caps (reserve_email_send). */
  async reserveSend(companyId: string, address: string, kind: 'reminder' | 'contact_confirm' | 'invite'): Promise<ReserveResult> {
    const { data, error } = await this.db.rpc('reserve_email_send', { p_company_id: companyId, p_address: address, p_kind: kind });
    if (error) throw new Error(`Could not check the daily email limits: ${error.message}`);
    return data as ReserveResult;
  }
}

// ---------------------------------------------------------------------------
// Confirm and stop links
// ---------------------------------------------------------------------------

/** One contact, as the confirm and stop pages need it. */
export interface LinkedContact {
  id: string;
  company_id: string;
  company_name: string;
  address: string;
  confirmed_at: string | null;
  opted_out_at: string | null;
}

/**
 * loadContactForLink — takes a link kind and the token from the address
 * bar, returns the contact it is about, or null when the link is broken,
 * expired, the contact is gone, or the contact now has a different
 * address than the one the link was sent to.
 */
export async function loadContactForLink(kind: ContactLinkKind, token: string): Promise<LinkedContact | null> {
  const settings = linkSettings();
  if (!settings) return null;
  const target = verifyContactLink(kind, token, settings.secret, new Date());
  if (!target) return null;
  const db = serverClient();
  const { data } = await db
    .from('notification_contacts')
    .select('id, company_id, address, channel, confirmed_at, opted_out_at, companies(name)')
    .eq('id', target.contact_id)
    .maybeSingle();
  if (!data || data.channel !== 'email' || shortFingerprint(data.address) !== target.fingerprint) return null;
  const company = data.companies as unknown as { name: string } | null;
  return {
    id: data.id,
    company_id: data.company_id,
    company_name: company?.name ?? 'A company',
    address: data.address,
    confirmed_at: data.confirmed_at,
    opted_out_at: data.opted_out_at,
  };
}

/**
 * maskAddress — "jane.doe@example.com" becomes "j•••@example.com", so a
 * forwarded link does not show the whole address to whoever opens it.
 */
export function maskAddress(address: string): string {
  const [user = '', domain = ''] = address.split('@');
  return `${user.slice(0, 1)}•••@${domain}`;
}

/** Why a confirmation email was not sent, in plain English for the owner or admin. */
const CONFIRM_REFUSALS: Record<string, string> = {
  not_set_up: 'Confirmation emails are not switched on yet. The address is saved and will be asked to confirm once they are.',
  already: 'This address is already confirmed.',
  stopped: 'This address asked not to get your reminders, so we cannot email it.',
  address_limit: 'This address has had several emails from us today. Please try again tomorrow.',
  company_limit: 'Your company has sent its daily limit of emails. Please try again tomorrow.',
  confirm_address_limit: 'We already sent this address two confirmation emails today. Please try again tomorrow.',
  confirm_company_limit: 'Your company has sent 25 confirmation emails today. Please try again tomorrow.',
  failed: 'The confirmation email could not be sent right now. Please try again later.',
};

/**
 * sendContactConfirmation — emails the owner of a new address a link to
 * confirm (or decline) a company's reminders.
 *
 * Takes: the contact's id. The CALLER must already have checked that the
 * signed-in person may manage this company's contacts (owner or admin).
 * Returns: { sent: true }, or { sent: false, message } explaining why not.
 *
 * Every confirmation email counts against the daily caps (2 per address
 * and 25 per company), so the "Send again" button cannot be used to flood
 * someone's inbox.
 */
export async function sendContactConfirmation(contactId: string): Promise<{ sent: true } | { sent: false; message: string }> {
  const refuse = (why: string) => ({ sent: false as const, message: CONFIRM_REFUSALS[why] ?? CONFIRM_REFUSALS.failed! });
  const settings = linkSettings();
  const sender = emailSender();
  if (!settings || !sender || !reminderSetup().ready) return refuse('not_set_up');

  const db = serverClient();
  const { data: c } = await db
    .from('notification_contacts')
    .select('id, company_id, address, channel, confirmed_at, opted_out_at, companies(name)')
    .eq('id', contactId)
    .maybeSingle();
  if (!c || c.channel !== 'email') return refuse('failed');
  if (c.confirmed_at) return refuse('already');
  if (c.opted_out_at) return refuse('stopped');

  const verdict = await new SupabaseReminderRepository(db).reserveSend(c.company_id, c.address, 'contact_confirm');
  if (verdict !== 'ok') return refuse(verdict);

  const now = new Date();
  const token = signContactLink('contact_confirm', { contact_id: c.id, fingerprint: shortFingerprint(c.address) }, settings.secret, now);
  const company = c.companies as unknown as { name: string } | null;
  const content = composeConfirmEmail(getBrand().name, company?.name ?? 'A company', `${settings.baseUrl}/email/confirm/${token}`);
  try {
    // A new key per minute: a double click cannot send two emails, but
    // "Send again" later on does send a fresh one (within the caps).
    await sender.send({ to: c.address, ...content, idempotencyKey: `confirm-${c.id}-${now.toISOString().slice(0, 16)}` });
  } catch {
    return refuse('failed');
  }
  return { sent: true };
}

/**
 * reserveInviteEmail — asks the database's daily caps whether we may email
 * an invite (staff or team) to this address now, and counts it if so.
 *
 * Takes: the company and the address. Returns: null when the email may go,
 * or a short plain-English reason why not (shown to the owner or admin,
 * who then gets the link to copy instead).
 *
 * WHY (security audit, Dec 18, 2026 ET)
 *   Anyone can sign up for free. Without this, invites were the one kind
 *   of email from our domain with no daily cap, so a stranger could use
 *   them to send lots of email to people who never asked for it. Invites
 *   now share the reminder caps (4 a day per address across all companies)
 *   plus 50 invite emails per company a day (migration 20261227000000),
 *   and never go to an address that asked the company to stop.
 * If the check itself fails (for example the server key is not set), the
 * email is not sent: failing towards "copy the link" is always safe.
 */
export async function reserveInviteEmail(companyId: string, address: string): Promise<string | null> {
  try {
    const verdict = await new SupabaseReminderRepository(serverClient()).reserveSend(companyId, address, 'invite');
    if (verdict === 'ok') return null;
    return INVITE_REFUSALS[verdict] ?? INVITE_REFUSALS.failed!;
  } catch {
    return INVITE_REFUSALS.failed!;
  }
}

/** Why an invite email was not sent, in plain English. */
const INVITE_REFUSALS: Record<string, string> = {
  stopped: 'This address asked not to get emails from your company, so we did not email it.',
  address_limit: 'This address has had several emails from us today, so we did not email it again.',
  company_limit: 'Your company has sent its daily limit of emails.',
  invite_company_limit: 'Your company has emailed 50 invites today, the daily limit.',
  failed: 'The email could not be sent just now.',
};
