/**
 * run.ts — the reminder job. A scheduler (Vercel Cron) calls runReminders
 * every 15 minutes; each run sends whatever is due right now.
 *
 * WHY EVERY 15 MINUTES, NOT ONCE A DAY
 *   "9:30 AM local" happens at a different UTC moment in Detroit, Los
 *   Angeles and Philadelphia, and moves with daylight saving time. Running
 *   often and asking "is it send time for this person yet?" (plan.ts)
 *   handles every zone with one job. Running twice is harmless: sent
 *   reminders are remembered and never repeated.
 *
 * WHAT ONE RUN DOES, FOR EACH SUBJECT
 *   1. evaluate the subject fresh with the engine (so a renewal approved
 *      a minute ago stops its reminders)
 *   2. plan which reminders are due now (plan.ts)
 *   3. write each one (messages.ts) with a signed link (links.ts)
 *   4. send it (senders.ts) and record the result, sent or failed
 *   A failure for one message never stops the others; failed ones are
 *   retried on the next run because only "sent" counts as done.
 */
import { todayIn } from '../engine/dates.js';
import { evaluate, type CompanyPolicy, type EvaluationInput, type LoadedPack } from '../engine/index.js';
import { signLink } from './links.js';
import { composeEmail, composeSms } from './messages.js';
import { planReminders, type PlannedReminder, type ReminderContact, type ReminderSubject } from './plan.js';
import { SendError, type EmailSender, type SmsSender } from './senders.js';

/** Everything the job needs to know about one subject. */
export interface ReminderBatch {
  subject: ReminderSubject;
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

/** The database calls the job needs (a Supabase version comes with the app). */
export interface ReminderRepository {
  /** Every active subject whose company has a rule pack turned on. */
  listBatches(): Promise<ReminderBatch[]>;
  /** Keys (plan.ts reminderKey) of reminders already sent for a subject. */
  sentKeys(subjectId: string): Promise<Set<string>>;
  recordDelivery(d: DeliveryRecord): Promise<void>;
}

export interface ReminderDeps {
  repo: ReminderRepository;
  email: EmailSender;
  sms: SmsSender;
  /** REMINDER_LINK_SECRET from the environment. */
  linkSecret: string;
  /** e.g. https://app.example.com (no trailing slash). */
  appBaseUrl: string;
  /** The name shown in messages. Product name not chosen yet (open question). */
  brand: string;
  now?: () => Date;
}

/** What one run did, for the job's log (counts only, no personal data). */
export interface RunSummary {
  subjects: number;
  sent: number;
  failed: number;
}

/**
 * sendOne — writes and sends one planned reminder, and records the result.
 * Never throws for a provider failure: it records "failed" instead.
 */
async function sendOne(deps: ReminderDeps, r: PlannedReminder, now: Date): Promise<'sent' | 'failed'> {
  const token = signLink(
    { company_id: r.subject.company_id, subject_id: r.subject.subject_id, requirement_id: r.requirement_id },
    deps.linkSecret,
    now,
  );
  const link = `${deps.appBaseUrl}/r/${token}`;
  let providerId: string | null = null;
  let error: string | null = null;
  try {
    if (r.contact.channel === 'email') {
      const content = composeEmail(r, link, deps.brand);
      // The plan key doubles as the idempotency key, so a retry after a
      // timeout can never deliver the same reminder twice.
      providerId = (await deps.email.send({ to: r.contact.address, ...content, idempotencyKey: r.key })).id;
    } else {
      providerId = (await deps.sms.send({ to: r.contact.address, body: composeSms(r, link, deps.brand) })).id;
    }
  } catch (err) {
    // Keep the error short and free of personal data.
    error = err instanceof SendError ? err.message : 'network or unexpected error while sending';
  }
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
  return error ? 'failed' : 'sent';
}

/**
 * runReminders — one run of the reminder job.
 * Takes: the dependencies. Returns: counts of subjects checked, reminders
 * sent and reminders that failed.
 */
export async function runReminders(deps: ReminderDeps): Promise<RunSummary> {
  const now = deps.now?.() ?? new Date();
  const summary: RunSummary = { subjects: 0, sent: 0, failed: 0 };

  for (const batch of await deps.repo.listBatches()) {
    summary.subjects += 1;
    if (batch.contacts.length === 0) continue;

    // "Today" in the subject's own time zone (house rule 8).
    const report = evaluate(batch.pack, { ...batch.facts, as_of: todayIn(batch.subject.time_zone, now) }, batch.policy);
    const planned = planReminders({
      now,
      subject: batch.subject,
      results: report.results,
      schedule: batch.pack.pack.reminders,
      contacts: batch.contacts,
      sent: await deps.repo.sentKeys(batch.subject.subject_id),
    });
    for (const reminder of planned) {
      summary[await sendOne(deps, reminder, now)] += 1;
    }
  }
  return summary;
}
