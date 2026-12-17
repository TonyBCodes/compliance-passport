/**
 * run.test.ts — the whole reminder job, end to end, with the real engine
 * and the Michigan AFC pack, and stand-ins for the database, Resend and
 * Twilio. We move a pretend clock through January 2027 and check what
 * goes out.
 *
 * The example worker: Jane D., direct care staff in Detroit, with a
 * verified CPR card good through Sunday, Jan 31, 2027. She is missing
 * other trainings too, which is why the daily email lists several items.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { LoadedPack } from '../../src/engine/index.js';
import { shortFingerprint } from '../../src/reminders/addresses.js';
import { verifyContactLink, verifyLink } from '../../src/reminders/links.js';
import type { ReminderContact } from '../../src/reminders/plan.js';
import { runReminders, type ReminderBatch } from '../../src/reminders/run.js';
import { InMemoryReminderRepository, RecordingEmailSender, RecordingSmsSender } from '../doubles/index.js';
import { credential, miAfc } from '../helpers.js';

const SECRET = 'test-secret-that-is-at-least-32-characters-long';
let pack: LoadedPack;
beforeAll(async () => {
  pack = await miAfc();
});

const CONFIRMED = new Date('2026-12-01');
const EMAIL: ReminderContact = {
  id: 'c-email',
  channel: 'email',
  address: 'office@example.com',
  time_zone: null,
  sms_consent_at: null,
  opted_out_at: null,
  confirmed_at: CONFIRMED,
};
const SMS: ReminderContact = {
  id: 'c-sms',
  channel: 'sms',
  address: '+13135550100',
  time_zone: null,
  sms_consent_at: new Date('2026-12-01'),
  opted_out_at: null,
  confirmed_at: null,
};

/** One subject with only a CPR card on file. */
function workerBatch(id: string, name: string, cprValidThrough: string, contacts: ReminderContact[] = [EMAIL, SMS]): ReminderBatch {
  return {
    subject: { company_id: 'co-1', subject_id: id, display_name: name, time_zone: 'America/Detroit' },
    company_name: 'Acme Care',
    pack,
    facts: {
      subject: { id, kind: 'person', attributes: { roles: ['direct_care_staff'] } },
      events: [{ event_type: 'start_independent_work', occurred_on: '2026-01-05' }],
      credentials: [credential('mi-afc.dcs.cpr', { issued_on: '2025-01-31', expires_on: cprValidThrough })],
    },
    contacts,
  };
}
const janeBatch = (cpr: string) => workerBatch('person-1', 'Jane D.', cpr);

function setup(...batches: ReminderBatch[]) {
  const repo = new InMemoryReminderRepository(batches);
  const email = new RecordingEmailSender();
  const sms = new RecordingSmsSender();
  const run = (nowIso: string) =>
    runReminders({ repo, email, sms, linkSecret: SECRET, appBaseUrl: 'https://app.example.com', brand: 'Docredi', now: () => new Date(nowIso) });
  return { repo, email, sms, run };
}

/** The CPR line of an email's text, if any. */
const cprLine = (text: string) => text.split('\n').find((l) => l.startsWith('- CPR'));
/** CPR texts only (the worker is missing other trainings, which also get texts). */
const cpr = (texts: string[]) => texts.filter((t) => t.includes('CPR'));

describe('the reminder job', () => {
  it('sends ONE email at 9:30 AM Detroit time listing everything due, with working links', async () => {
    const { email, sms, run } = setup(janeBatch('2027-01-31'));
    const summary = await run('2027-01-25T14:30:00Z'); // Monday, Jan 25, 9:30 AM EST
    expect(email.sent).toHaveLength(1);
    expect(summary.emails).toBe(1);
    const mail = email.sent[0]!;
    expect(mail.to).toBe('office@example.com');
    expect(cprLine(mail.text)).toBe('- CPR, including a hands-on demonstration for Jane D. ends on Jan 31, 2027 (7 days left).');
    expect(mail.text).toContain('Here is what needs attention for Acme Care:');
    expect(cpr(sms.sent.map((s) => s.body))).toHaveLength(1);

    // The link under the CPR line points back at Jane's CPR requirement.
    const lines = mail.text.split('\n');
    const link = lines[lines.indexOf(cprLine(mail.text)!) + 1]!;
    const token = /\/r\/([A-Za-z0-9_.-]+)/.exec(link)![1]!;
    expect(verifyLink(token, SECRET, new Date('2027-01-25T14:30:00Z'))).toEqual({
      company_id: 'co-1',
      subject_id: 'person-1',
      requirement_id: 'mi-afc.dcs.cpr',
    });
  });

  it('every email has a working "stop" link and the one-click unsubscribe headers', async () => {
    const { email, run } = setup(janeBatch('2027-01-31'));
    await run('2027-01-25T14:30:00Z');
    const mail = email.sent[0]!;
    const stop = /Stop these emails: (\S+)/.exec(mail.text)![1]!;
    const token = /\/email\/stop\/([A-Za-z0-9_.-]+)$/.exec(stop)![1]!;
    expect(verifyContactLink('contact_stop', token, SECRET, new Date('2027-01-25T14:30:00Z'))).toEqual({
      contact_id: 'c-email',
      fingerprint: shortFingerprint('office@example.com'),
    });
    // A stop link is not a confirm link.
    expect(verifyContactLink('contact_confirm', token, SECRET, new Date('2027-01-25T14:30:00Z'))).toBeNull();
    expect(mail.headers).toEqual({ 'List-Unsubscribe': `<${stop}/one-click>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });
  });

  it('gathers several staff into one email for the office, worst news first', async () => {
    const { email, run } = setup(workerBatch('p-1', 'Jane D.', '2027-01-31'), workerBatch('p-2', 'Sam K.', '2027-01-26'));
    await run('2027-01-25T14:30:00Z');
    expect(email.sent).toHaveLength(1);
    const cprLines = email.sent[0]!.text.split('\n').filter((l) => l.startsWith('- CPR'));
    expect(cprLines).toEqual([
      '- CPR, including a hands-on demonstration for Sam K. ends on Jan 26, 2027 (2 days left).',
      '- CPR, including a hands-on demonstration for Jane D. ends on Jan 31, 2027 (7 days left).',
    ]);
  });

  it('one address on two contact rows gets one email with no repeated lines, and both rows count as sent', async () => {
    const own: ReminderContact = { ...EMAIL, id: 'c-own', address: 'Office@Example.com' };
    const { repo, email, run } = setup(workerBatch('p-1', 'Jane D.', '2027-01-31', [EMAIL, own]));
    await run('2027-01-25T14:30:00Z');
    expect(email.sent).toHaveLength(1);
    expect(email.sent[0]!.text.split('\n').filter((l) => l.startsWith('- CPR'))).toHaveLength(1);
    const cprSent = repo.deliveries.filter((d) => d.requirement_id === 'mi-afc.dcs.cpr' && d.status === 'sent');
    expect(cprSent.map((d) => d.contact_id).sort()).toEqual(['c-email', 'c-own']);
  });

  it('running again never sends the same reminder twice', async () => {
    const { email, run } = setup(janeBatch('2027-01-31'));
    await run('2027-01-25T14:30:00Z');
    await run('2027-01-25T14:45:00Z');
    await run('2027-01-25T16:00:00Z');
    expect(email.sent).toHaveLength(1);
  });

  it('walks through every tier, then the expired alert, one line each', async () => {
    const { repo, email, run } = setup(janeBatch('2027-01-31'));
    repo.perAddressPerDay = 100; // the stand-in's cap never resets by day
    for (const day of ['2027-01-02', '2027-01-18', '2027-01-25', '2027-01-31', '2027-02-01', '2027-02-02']) {
      await run(`${day}T14:30:00Z`);
    }
    const lines = email.sent.map((e) => cprLine(e.text)).filter(Boolean);
    expect(lines).toEqual([
      expect.stringContaining('(30 days left)'),
      expect.stringContaining('(14 days left)'),
      expect.stringContaining('(7 days left)'),
      expect.stringContaining('(1 day left)'),
      '- CPR, including a hands-on demonstration for Jane D. expired: its last good day was Jan 31, 2027.',
    ]);
  });

  it('works from one daily run in the late morning (the free Vercel plan)', async () => {
    const { email, run } = setup(janeBatch('2027-01-31'));
    await run('2027-01-25T16:40:00Z'); // 11:40 AM in Detroit
    expect(cprLine(email.sent[0]!.text)).toContain('(7 days left)');
  });

  it('sends nothing to an address that is not confirmed yet', async () => {
    const unconfirmed = { ...EMAIL, confirmed_at: null };
    const { email, run } = setup(workerBatch('p-1', 'Jane D.', '2027-01-31', [unconfirmed]));
    await run('2027-01-25T14:30:00Z');
    expect(email.sent).toEqual([]);
  });

  it('holds the email when the daily cap is reached or the address said stop, and sends it later', async () => {
    const { repo, email, run } = setup(janeBatch('2027-01-31'));
    repo.perAddressPerDay = 0;
    const summary = await run('2027-01-25T14:30:00Z');
    expect(email.sent).toEqual([]);
    expect(summary.held).toBeGreaterThan(0);
    expect(repo.deliveries.filter((d) => d.channel === 'email')).toEqual([]); // nothing marked sent

    repo.perAddressPerDay = 4; // the next day, room again
    await run('2027-01-26T14:30:00Z');
    expect(cprLine(email.sent[0]!.text)).toContain('(6 days left)');

    repo.stopped.add('office@example.com');
    await run('2027-01-31T14:30:00Z');
    expect(email.sent).toHaveLength(1);
  });

  it('a failed send is recorded and retried on the next run', async () => {
    const { repo, email, run } = setup(janeBatch('2027-01-31'));
    email.failNext = 100; // the email provider is down
    await run('2027-01-25T14:30:00Z');
    const failed = repo.deliveries.filter((d) => d.status === 'failed' && d.requirement_id === 'mi-afc.dcs.cpr' && d.channel === 'email');
    expect(failed).toHaveLength(1);
    expect(failed[0]!.error).toBe('resend refused the message (HTTP 503)');
    expect(failed[0]!.error).not.toContain('office@example.com');

    email.failNext = 0; // it is back
    await run('2027-01-25T14:45:00Z');
    expect(email.sent.filter((e) => cprLine(e.text))).toHaveLength(1);
  });

  it('once the renewal is approved, CPR reminders stop', async () => {
    const batch = janeBatch('2027-01-31');
    const { email, run } = setup(batch);
    batch.facts.credentials = [credential('mi-afc.dcs.cpr', { issued_on: '2027-01-20', expires_on: '2029-01-31' })];
    await run('2027-01-25T14:30:00Z');
    expect(email.sent.map((e) => cprLine(e.text)).filter(Boolean)).toEqual([]);
  });

  it('sends nothing at 3 AM local, nothing to a subject with no contacts, and no texts without a text sender', async () => {
    const { email, sms, run } = setup(janeBatch('2027-01-31'));
    await run('2027-01-25T08:00:00Z'); // 3 AM in Detroit
    expect(email.sent.length + sms.sent.length).toBe(0);

    const lonely = { ...janeBatch('2027-01-31'), contacts: [] };
    const summary = await setup(lonely).run('2027-01-25T14:30:00Z');
    expect(summary).toEqual({ subjects: 1, emails: 0, sent: 0, failed: 0, held: 0 });

    const repo = new InMemoryReminderRepository([janeBatch('2027-01-31')]);
    const mail = new RecordingEmailSender();
    await runReminders({ repo, email: mail, linkSecret: SECRET, appBaseUrl: 'https://x.example', brand: 'Docredi', now: () => new Date('2027-01-25T14:30:00Z') });
    expect(repo.deliveries.some((d) => d.channel === 'sms')).toBe(false);
    expect(mail.sent).toHaveLength(1);
  });
});
