/**
 * run.ts — the reminder job. A scheduler (Vercel Cron) calls runReminders;
 * each run sends whatever is due right now.
 *
 * HOW OFTEN IT RUNS
 *   Ideally every 15 minutes: "9:30 AM local" happens at a different UTC
 *   moment in Detroit and in Michigan's Central-time counties, and moves
 *   with daylight saving time. Running often and asking "is it send time
 *   for this home yet?" (plan.ts) handles every zone with one job. On
 *   Vercel's free (Hobby) plan a job may run only once a day, so
 *   web/vercel.json starts with one daily run after 9:30 in every US
 *   zone we serve; the code works the same either way. Running twice is
 *   harmless: sent reminders are remembered and never repeated.
 *
 * WHAT ONE RUN DOES
 *   1. For each subject (a staff member, a home...): evaluate it fresh with
 *      the engine, so a renewal approved a minute ago stops its reminders,
 *      and plan which reminders are due now (plan.ts).
 *   2. Gather every due EMAIL reminder by company and address, so each
 *      person gets ONE email listing everything (messages.ts
 *      composeDigestEmail), not one email per card.
 *   3. Before each email, ask the database's daily caps
 *      (reserve_email_send). If the company or the address has had its
 *      share today, or the address asked to stop, the email is held: its
 *      reminders stay unsent and go out on a later run.
 *   4. Send it, and record every reminder in it as sent (or failed).
 *   Text messages (not switched on yet) still go one per reminder.
 *   A failure for one email never stops the others; failed ones are
 *   retried on the next run because only "sent" counts as done.
 */
import { createHash } from 'node:crypto';
import { todayIn } from '../engine/dates.js';
import { evaluate, type CompanyPolicy, type EvaluationInput, type LoadedPack } from '../engine/index.js';
import { normalizeAddress, shortFingerprint } from './addresses.js';
import { signContactLink, signLink } from './links.js';
import { composeDigestEmail, composeSms, type DigestItem } from './messages.js';
import { planReminders, type PlannedReminder, type ReminderContact, type ReminderSubject } from './plan.js';
import { SendError, type EmailSender, type SmsSender } from './senders.js';

/** Everything the job needs to know about one subject. */
export interface ReminderBatch {
  subject: ReminderSubject;
  /** The customer company's name, shown in the email body (never the subject line). */
  company_name: string;
  pack: LoadedPack;
  policy?: CompanyPolicy;
  /** The subject's facts for the engine (as_of is filled in by the job). */
  facts: Omit<EvaluationInput, 'as_of'>;
  /** Contacts for this subject plus the company-wide ones. */
  contacts: ReminderContact[];
}

/** One row for reminder_deliveries. */
export interface DeliveryRecord {
  company_id: string;
  subject_id: string;
  contact_id: string;
  requirement_id: string;
  lapse_on: string;
  days_before: number;
  channel: 'email' | 'sms';
  status: 'sent' | 'failed';
  provider_message_id: string | null;
  error: string | null;
  scheduled_for: Date;
}

/**
 * The database's answer to "may we send this email?" (reserve_email_send).
 * 'ok' means it has been counted; anything else is the reason it may not.
 */
export type ReserveResult =
  | 'ok'
  | 'stopped'
  | 'address_limit'
  | 'company_limit'
  | 'confirm_address_limit'
  | 'confirm_company_limit'
  // Invite emails only (migration 20261227000000): 50 per company a day.
  | 'invite_company_limit';

/** The database calls the job needs (the Supabase version is in web/src/lib/server/reminders.ts). */
export interface ReminderRepository {
  /** Every active subject whose company has a rule pack turned on. */
  listBatches(): Promise<ReminderBatch[]>;
  /** Keys (plan.ts reminderKey) of reminders already sent for a subject. */
  sentKeys(subjectId: string): Promise<Set<string>>;
  recordDelivery(d: DeliveryRecord): Promise<void>;
  /** Checks the daily caps and stop list, and counts the email if allowed. */
  reserveSend(companyId: string, address: string, kind: 'reminder'): Promise<ReserveResult>;
}

export interface ReminderDeps {
  repo: ReminderRepository;
  email: EmailSender;
  /** Text messages: leave out until Twilio is set up (texts are then skipped). */
  sms?: SmsSender;
  /** REMINDER_LINK_SECRET from the environment. */
  linkSecret: string;
  /** e.g. https://docredi.com (no trailing slash). */
  appBaseUrl: string;
  /** The name shown in messages, e.g. "Docredi". */
  brand: string;
  now?: () => Date;
}

/** What one run did, for the job's log (counts only, no personal data). */
export interface RunSummary {
  /** Subjects checked. */
  subjects: number;
  /** Emails sent (each may list several reminders). */
  emails: number;
  /** Reminders delivered, by email or text. */
  sent: number;
  /** Reminders whose send failed (retried next run). */
  failed: number;
  /** Reminders held back by a daily cap or a "stop" (sent on a later run, or never if stopped). */
  held: number;
}

/** A planned reminder plus the company name it belongs to. */
interface Due {
  reminder: PlannedReminder;
  company_name: string;
}

/**
 * record — writes one reminder_deliveries row for a planned reminder.
 * Takes the deps, the reminder, the provider's id and an error (or null).
 */
async function record(deps: ReminderDeps, r: PlannedReminder, providerId: string | null, error: string | null): Promise<void> {
  await deps.repo.recordDelivery({
    company_id: r.subject.company_id,
    subject_id: r.subject.subject_id,
    contact_id: r.contact.id,
    requirement_id: r.requirement_id,
    lapse_on: r.lapse_on,
    days_before: r.days_before,
    channel: r.contact.channel,
    status: error ? 'failed' : 'sent',
    provider_message_id: providerId,
    error,
    scheduled_for: r.scheduled_for,
  });
}

/** shortError — a send error, short and free of personal data. */
function shortError(err: unknown): string {
  return err instanceof SendError ? err.message : 'network or unexpected error while sending';
}

/** reminderLink — the signed "open this in the app" link for one reminder. */
function reminderLink(deps: ReminderDeps, r: PlannedReminder, now: Date): string {
  const token = signLink(
    { company_id: r.subject.company_id, subject_id: r.subject.subject_id, requirement_id: r.requirement_id },
    deps.linkSecret,
    now,
  );
  return `${deps.appBaseUrl}/r/${token}`;
}

/**
 * sendSms — sends one text for one reminder and records the result.
 * Never throws for a provider failure: it records "failed" instead.
 */
async function sendSms(deps: ReminderDeps, sms: SmsSender, r: PlannedReminder, now: Date): Promise<'sent' | 'failed'> {
  let providerId: string | null = null;
  let error: string | null = null;
  try {
    providerId = (await sms.send({ to: r.contact.address, body: composeSms(r, reminderLink(deps, r, now), deps.brand) })).id;
  } catch (err) {
    error = shortError(err);
  }
  await record(deps, r, providerId, error);
  return error ? 'failed' : 'sent';
}

/**
 * orderForEmail — the order lines appear in an email: already lapsed
 * first, then fewest days left, then by name, so the worst news is on top.
 */
function orderForEmail(a: PlannedReminder, b: PlannedReminder): number {
  return (
    a.days_left - b.days_left ||
    a.subject.display_name.localeCompare(b.subject.display_name) ||
    a.requirement_name.localeCompare(b.requirement_name)
  );
}

/**
 * sendDigest — sends ONE email listing every reminder due for one address
 * at one company, after checking the daily caps, and records each reminder.
 *
 * Takes: the deps, the reminders (all for the same company and address)
 * and the current moment. Returns how many reminders were sent, failed or
 * held, and whether an email went out.
 *
 * Several contact rows can share an address (e.g. the owner is both a
 * company-wide contact and a staff member). The email lists each record's
 * requirement once, but every row's reminder is recorded as sent, so none
 * of them is sent again.
 */
async function sendDigest(
  deps: ReminderDeps,
  due: Due[],
  now: Date,
): Promise<{ sent: number; failed: number; held: number; emails: number }> {
  const reminders = due.map((d) => d.reminder);
  const first = reminders[0]!;
  const companyId = first.subject.company_id;
  const address = first.contact.address;

  const verdict = await deps.repo.reserveSend(companyId, address, 'reminder');
  if (verdict !== 'ok') return { sent: 0, failed: 0, held: reminders.length, emails: 0 };

  // One line per record + requirement, even if several contact rows matched.
  const seen = new Set<string>();
  const lines: DigestItem[] = [];
  for (const r of [...reminders].sort(orderForEmail)) {
    const line = `${r.subject.subject_id}|${r.requirement_id}`;
    if (seen.has(line)) continue;
    seen.add(line);
    lines.push({ reminder: r, link: reminderLink(deps, r, now) });
  }

  // The stop link names one of the address's contact rows (the lowest id,
  // so it is the same every day); stopping it stops them all.
  const stopContact = [...reminders].map((r) => r.contact.id).sort()[0]!;
  const stopToken = signContactLink('contact_stop', { contact_id: stopContact, fingerprint: shortFingerprint(address) }, deps.linkSecret, now);
  const stopLink = `${deps.appBaseUrl}/email/stop/${stopToken}`;
  const content = composeDigestEmail(lines, deps.brand, due[0]!.company_name, stopLink);

  // Same reminders = same key, so a retry after a timeout cannot deliver
  // the same email twice (Resend remembers keys for 24 hours).
  const idempotencyKey = `digest-${createHash('sha256')
    .update(reminders.map((r) => r.key).sort().join('\n'))
    .digest('hex')}`;

  let providerId: string | null = null;
  let error: string | null = null;
  try {
    providerId = (
      await deps.email.send({
        to: address,
        ...content,
        idempotencyKey,
        // Lets mail apps show their own "Unsubscribe" button; a one-click
        // POST to this address stops the emails (RFC 8058).
        headers: {
          'List-Unsubscribe': `<${stopLink}/one-click>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
      })
    ).id;
  } catch (err) {
    error = shortError(err);
  }
  for (const r of reminders) await record(deps, r, providerId, error);
  return error ? { sent: 0, failed: reminders.length, held: 0, emails: 0 } : { sent: reminders.length, failed: 0, held: 0, emails: 1 };
}

/**
 * runReminders — one run of the reminder job.
 * Takes: the dependencies. Returns: counts of subjects checked, emails
 * sent, and reminders sent, failed and held.
 */
export async function runReminders(deps: ReminderDeps): Promise<RunSummary> {
  const now = deps.now?.() ?? new Date();
  const summary: RunSummary = { subjects: 0, emails: 0, sent: 0, failed: 0, held: 0 };

  // Step 1: everything due now, across all subjects.
  const due: Due[] = [];
  for (const batch of await deps.repo.listBatches()) {
    summary.subjects += 1;
    // Texts are skipped entirely until a text sender is set up.
    const contacts = batch.contacts.filter((c) => c.channel === 'email' || deps.sms);
    if (contacts.length === 0) continue;

    // "Today" in the subject's own time zone (house rule 8).
    const report = evaluate(batch.pack, { ...batch.facts, as_of: todayIn(batch.subject.time_zone, now) }, batch.policy);
    const planned = planReminders({
      now,
      subject: batch.subject,
      results: report.results,
      schedule: batch.pack.pack.reminders,
      contacts,
      sent: await deps.repo.sentKeys(batch.subject.subject_id),
    });
    for (const reminder of planned) due.push({ reminder, company_name: batch.company_name });
  }

  // Step 2: texts, one per reminder.
  for (const d of due.filter((x) => x.reminder.contact.channel === 'sms')) {
    summary[await sendSms(deps, deps.sms!, d.reminder, now)] += 1;
  }

  // Step 3: emails, one per company and address.
  const groups = new Map<string, Due[]>();
  for (const d of due.filter((x) => x.reminder.contact.channel === 'email')) {
    const key = `${d.reminder.subject.company_id}|${normalizeAddress(d.reminder.contact.address)}`;
    groups.set(key, [...(groups.get(key) ?? []), d]);
  }
  for (const group of groups.values()) {
    const result = await sendDigest(deps, group, now);
    summary.emails += result.emails;
    summary.sent += result.sent;
    summary.failed += result.failed;
    summary.held += result.held;
  }
  return summary;
}
