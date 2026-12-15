/**
 * run.test.ts — the whole reminder job, end to end, with the real engine
 * and the Michigan AFC pack, and stand-ins for the database, Resend and
 * Twilio. We move a pretend clock through January 2027 and check what
 * goes out.
 *
 * The example worker: Jane D., direct care staff in Detroit, with a
 * verified CPR card good through Sunday, Jan 31, 2027.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { LoadedPack } from '../../src/engine/index.js';
import { verifyLink } from '../../src/reminders/links.js';
import type { ReminderContact } from '../../src/reminders/plan.js';
import { runReminders, type ReminderBatch } from '../../src/reminders/run.js';
import { InMemoryReminderRepository, RecordingEmailSender, RecordingSmsSender } from '../doubles/index.js';
import { credential, miAfc } from '../helpers.js';

const SECRET = 'test-secret-that-is-at-least-32-characters-long';
let pack: LoadedPack;
beforeAll(async () => {
  pack = await miAfc();
});

const EMAIL: ReminderContact = { id: 'c-email', channel: 'email', address: 'office@example.com', time_zone: null, sms_consent_at: null, opted_out_at: null };
const SMS: ReminderContact = { id: 'c-sms', channel: 'sms', address: '+13135550100', time_zone: null, sms_consent_at: new Date('2026-12-01'), opted_out_at: null };

/** One subject (Jane) with only a CPR card on file. */
function janeBatch(cprValidThrough: string): ReminderBatch {
  return {
    subject: { company_id: 'co-1', subject_id: 'person-1', display_name: 'Jane D.', time_zone: 'America/Detroit' },
    pack,
    facts: {
      subject: { id: 'person-1', kind: 'person', attributes: { roles: ['direct_care_staff'] } },
      events: [{ event_type: 'start_independent_work', occurred_on: '2026-01-05' }],
      credentials: [credential('mi-afc.dcs.cpr', { issued_on: '2025-01-31', expires_on: cprValidThrough })],
    },
    contacts: [EMAIL, SMS],
  };
}

function setup(batch: ReminderBatch) {
  const repo = new InMemoryReminderRepository([batch]);
  const email = new RecordingEmailSender();
  const sms = new RecordingSmsSender();
  const run = (nowIso: string) =>
    runReminders({ repo, email, sms, linkSecret: SECRET, appBaseUrl: 'https://app.example.com', brand: 'Compliance Passport', now: () => new Date(nowIso) });
  return { repo, email, sms, run };
}

/** CPR's messages only (the worker is missing other trainings, which also get reminders). */
const cpr = (texts: string[]) => texts.filter((t) => t.includes('CPR'));

describe('the reminder job', () => {
  it('sends the 7-day CPR reminder by email and text at 9:30 AM Detroit time, with a working link', async () => {
    const { email, sms, run } = setup(janeBatch('2027-01-31'));
    await run('2027-01-25T14:30:00Z'); // Monday, Jan 25, 9:30 AM EST
    const emails = email.sent.filter((e) => e.subject.includes('CPR'));
    expect(emails).toHaveLength(1);
    expect(emails[0]!.subject).toBe('Reminder: CPR, including a hands-on demonstration for Jane D. ends on Jan 31, 2027 (7 days left).');
    expect(cpr(sms.sent.map((s) => s.body))).toHaveLength(1);

    // The link in the email points back at Jane's CPR requirement.
    const token = /\/r\/([A-Za-z0-9_.-]+)/.exec(emails[0]!.text)![1]!;
    expect(verifyLink(token, SECRET, new Date('2027-01-25T14:30:00Z'))).toEqual({
      company_id: 'co-1',
      subject_id: 'person-1',
      requirement_id: 'mi-afc.dcs.cpr',
    });
  });

  it('running again (every 15 minutes) never sends the same reminder twice', async () => {
    const { email, run } = setup(janeBatch('2027-01-31'));
    await run('2027-01-25T14:30:00Z');
    const after = email.sent.length;
    await run('2027-01-25T14:45:00Z');
    await run('2027-01-25T16:00:00Z');
    expect(email.sent.length).toBe(after);
  });

  it('walks through every tier, then the expired alert, one message each', async () => {
    const { email, run } = setup(janeBatch('2027-01-31'));
    for (const day of ['2027-01-02', '2027-01-18', '2027-01-25', '2027-01-31', '2027-02-01', '2027-02-02']) {
      await run(`${day}T14:30:00Z`);
    }
    const subjects = cpr(email.sent.map((e) => e.subject));
    expect(subjects).toEqual([
      expect.stringContaining('(30 days left)'),
      expect.stringContaining('(14 days left)'),
      expect.stringContaining('(7 days left)'),
      expect.stringContaining('(1 day left)'),
      'Action needed: CPR, including a hands-on demonstration for Jane D. expired: its last good day was Jan 31, 2027.',
    ]);
  });

  it('a failed send is recorded and retried on the next run', async () => {
    const { repo, email, run } = setup(janeBatch('2027-01-31'));
    email.failNext = 100; // the email provider is down
    await run('2027-01-25T14:30:00Z');
    const failed = repo.deliveries.filter((d) => d.status === 'failed' && d.requirement_id === 'mi-afc.dcs.cpr');
    expect(failed).toHaveLength(1);
    expect(failed[0]!.error).toBe('resend refused the message (HTTP 503)');
    expect(failed[0]!.error).not.toContain('office@example.com');

    email.failNext = 0; // it is back
    await run('2027-01-25T14:45:00Z');
    expect(cpr(email.sent.map((e) => e.subject))).toHaveLength(1);
  });

  it('once the renewal is approved, CPR reminders stop', async () => {
    const batch = janeBatch('2027-01-31');
    const { email, run } = setup(batch);
    // Renewed card approved on Jan 20: good through 2029.
    batch.facts.credentials = [credential('mi-afc.dcs.cpr', { issued_on: '2027-01-20', expires_on: '2029-01-31' })];
    await run('2027-01-25T14:30:00Z');
    expect(cpr(email.sent.map((e) => e.subject))).toEqual([]);
  });

  it('sends nothing at 3 AM local, and nothing to a subject with no contacts', async () => {
    const { email, sms, run } = setup(janeBatch('2027-01-31'));
    await run('2027-01-25T08:00:00Z'); // 3 AM in Detroit
    expect(email.sent.length + sms.sent.length).toBe(0);

    const lonely = { ...janeBatch('2027-01-31'), contacts: [] };
    const summary = await setup(lonely).run('2027-01-25T14:30:00Z');
    expect(summary).toEqual({ subjects: 1, sent: 0, failed: 0 });
  });
});
