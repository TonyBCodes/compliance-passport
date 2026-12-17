/**
 * messages-and-senders.test.ts — the words of each reminder, the signed
 * links, and the exact requests sent to Resend and Twilio (through a fake
 * fetch: no network, no keys, no real messages).
 */
import { describe, expect, it } from 'vitest';
import { signLink, verifyLink } from '../../src/reminders/links.js';
import {
  composeConfirmEmail,
  composeDigestEmail,
  composeEmail,
  composeSms,
  DIGEST_MAX_LINES,
  digestSubject,
  escapeHtml,
  formatDate,
  headline,
} from '../../src/reminders/messages.js';
import type { PlannedReminder } from '../../src/reminders/plan.js';
import { ResendEmailSender, SendError, sendersFromEnv, TwilioSmsSender } from '../../src/reminders/senders.js';
import { fakeFetch } from '../doubles/index.js';

const SECRET = 'test-secret-that-is-at-least-32-characters-long';
const NOW = new Date('2027-01-25T14:30:00Z');

function reminder(over: Partial<PlannedReminder> = {}): PlannedReminder {
  return {
    key: 'k',
    subject: { company_id: 'co-1', subject_id: 'person-1', display_name: 'Jane D.', time_zone: 'America/Detroit' },
    contact: { id: 'c', channel: 'email', address: 'jane@example.com', time_zone: null, sms_consent_at: null, opted_out_at: null, confirmed_at: new Date('2026-12-01') },
    requirement_id: 'mi-afc.dcs.cpr',
    requirement_name: 'CPR',
    kind: 'ends',
    date_shown: '2027-01-31',
    lapse_on: '2027-02-01',
    days_before: 7,
    days_left: 7,
    scheduled_for: NOW,
    ...over,
  };
}

describe('reminder wording', () => {
  it('says what, whose, when and how many days are left', () => {
    expect(formatDate('2027-01-31')).toBe('Jan 31, 2027');
    expect(headline(reminder())).toBe('CPR for Jane D. ends on Jan 31, 2027 (7 days left).');
    expect(headline(reminder({ days_left: 1 }))).toContain('(1 day left)');
    expect(headline(reminder({ days_left: 0, days_before: 0 }))).toBe('CPR for Jane D. expired: its last good day was Jan 31, 2027.');
    expect(headline(reminder({ kind: 'due', date_shown: '2027-02-01', days_left: 7 }))).toBe('CPR for Jane D. is due by Feb 1, 2027 (7 days left).');
    expect(headline(reminder({ kind: 'due', date_shown: '2027-02-01', days_left: -3, days_before: 0 }))).toContain('is overdue');
  });

  it('texts include the link and how to opt out', () => {
    const sms = composeSms(reminder(), 'https://app.example.com/r/abc', 'Compliance Passport');
    expect(sms).toBe('Compliance Passport: CPR for Jane D. ends on Jan 31, 2027 (7 days left). Open: https://app.example.com/r/abc Reply STOP to opt out.');
  });

  it('emails never ask for passwords, and escape names typed by customers', () => {
    const email = composeEmail(reminder({ subject: { ...reminder().subject, display_name: '<script>x</script>' } }), 'https://a/r/t', 'CP');
    expect(email.subject).toMatch(/^Reminder: /);
    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain(escapeHtml('<script>x</script>'));
    expect(email.text).toMatch(/never ask for passwords/);
    expect(composeEmail(reminder({ days_left: 0, days_before: 0 }), 'https://a', 'CP').subject).toMatch(/^Action needed: /);
  });
});

describe('signed links', () => {
  const target = { company_id: 'co-1', subject_id: 'person-1', requirement_id: 'mi-afc.dcs.cpr' };

  it('round-trips, and carries ids only', () => {
    const token = signLink(target, SECRET, NOW);
    expect(verifyLink(token, SECRET, NOW)).toEqual(target);
    const payload = Buffer.from(token.split('.')[0]!, 'base64url').toString();
    expect(payload).not.toMatch(/Jane|CPR|2027-01-31/);
  });

  it('rejects edited, wrongly signed and expired links', () => {
    const token = signLink(target, SECRET, NOW);
    const [body, sig] = token.split('.');
    const edited = Buffer.from(JSON.stringify({ k: 'reminder', c: 'other-co', s: 'x', r: 'y', exp: 9e9 })).toString('base64url');
    expect(verifyLink(`${edited}.${sig}`, SECRET, NOW)).toBeNull();
    expect(verifyLink(token, 'another-secret-that-is-also-32-characters', NOW)).toBeNull();
    expect(verifyLink(`${body}`, SECRET, NOW)).toBeNull();
    expect(verifyLink(token, SECRET, new Date(NOW.getTime() + 15 * 86_400_000))).toBeNull();
  });

  it('refuses a weak secret', () => {
    expect(() => signLink(target, 'short', NOW)).toThrow(/at least 32 characters/);
  });
});

describe('Resend (email)', () => {
  it('posts the email with the key, sender and idempotency key', async () => {
    const { fetch, requests } = fakeFetch(200, { id: 'email-123' });
    const sender = new ResendEmailSender('re_test_key', 'Reminders <reminders@example.com>', fetch);
    const result = await sender.send({ to: 'jane@example.com', subject: 'S', text: 'T', html: '<p>T</p>', idempotencyKey: 'key-1' });
    expect(result).toEqual({ id: 'email-123' });
    const [req] = requests;
    expect(req!.url).toBe('https://api.resend.com/emails');
    const headers = req!.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer re_test_key');
    expect(headers['Idempotency-Key']).toBe('key-1');
    expect(JSON.parse(req!.init.body as string)).toEqual({
      from: 'Reminders <reminders@example.com>',
      to: ['jane@example.com'],
      subject: 'S',
      text: 'T',
      html: '<p>T</p>',
    });
  });

  it('a refusal becomes a SendError with the status only', async () => {
    const { fetch } = fakeFetch(422, { message: 'bad address jane@example.com' });
    const err = await new ResendEmailSender('k', 'f@example.com', fetch)
      .send({ to: 'jane@example.com', subject: 'S', text: 'T', html: 'H', idempotencyKey: 'k' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SendError);
    expect(String((err as Error).message)).not.toContain('jane@example.com');
  });
});

describe('Twilio (text messages)', () => {
  it('posts a form with To, Body and the Messaging Service, using Basic auth', async () => {
    const { fetch, requests } = fakeFetch(201, { sid: 'SM123' });
    const sender = new TwilioSmsSender('AC_test', 'token_test', 'MG_test', fetch);
    expect(await sender.send({ to: '+13135550100', body: 'Hello' })).toEqual({ id: 'SM123' });
    const [req] = requests;
    expect(req!.url).toBe('https://api.twilio.com/2010-04-01/Accounts/AC_test/Messages.json');
    const headers = req!.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Basic ${Buffer.from('AC_test:token_test').toString('base64')}`);
    expect(Object.fromEntries(new URLSearchParams(req!.init.body as string))).toEqual({
      To: '+13135550100',
      Body: 'Hello',
      MessagingServiceSid: 'MG_test',
    });
  });

  it('a refusal becomes a SendError', async () => {
    const { fetch } = fakeFetch(400, { code: 21211 });
    await expect(new TwilioSmsSender('AC', 't', 'MG', fetch).send({ to: '+1', body: 'x' })).rejects.toBeInstanceOf(SendError);
  });
});

describe('settings', () => {
  it('names a missing setting without printing any value', () => {
    expect(() => sendersFromEnv({ RESEND_API_KEY: 'secret-value' })).toThrow('RESEND_FROM is not set.');
  });
});

describe('the daily email (one per person)', () => {
  const item = (over: Partial<PlannedReminder> = {}) => ({ reminder: reminder(over), link: 'https://app.example.com/r/t' });

  it('one item keeps the single-reminder subject; several are counted, worst news first', () => {
    expect(digestSubject([item()])).toBe('Reminder: CPR for Jane D. ends on Jan 31, 2027 (7 days left).');
    expect(digestSubject([item(), item({ days_left: 3 })])).toBe('Reminder: 2 renewals coming up');
    expect(digestSubject([item({ days_left: 0 }), item({ days_left: -2 }), item()])).toBe('Action needed: 2 expired or overdue, 1 coming up');
    expect(digestSubject([item({ days_left: 0 }), item({ days_left: -1 })])).toBe('Action needed: 2 expired or overdue');
  });

  it('never puts the company name in the subject line, and escapes it in the HTML', () => {
    const mail = composeDigestEmail([item(), item()], 'Docredi', '<b>Evil</b> Co', 'https://app.example.com/email/stop/x');
    expect(mail.subject).not.toContain('Evil');
    expect(mail.html).toContain('&lt;b&gt;Evil&lt;/b&gt; Co');
    expect(mail.html).not.toContain('<b>Evil</b>');
    expect(mail.text).toContain('Stop these emails: https://app.example.com/email/stop/x');
    expect(mail.text).toContain('We never ask for passwords or codes by email.');
  });

  it(`lists at most ${DIGEST_MAX_LINES} lines and counts the rest`, () => {
    const many = Array.from({ length: DIGEST_MAX_LINES + 4 }, () => item());
    const mail = composeDigestEmail(many, 'Docredi', 'Acme', 'https://s');
    expect(mail.text.split('\n').filter((l) => l.startsWith('- '))).toHaveLength(DIGEST_MAX_LINES);
    expect(mail.text).toContain('...and 4 more. Open Docredi to see them all.');
  });
});

describe('the confirmation email', () => {
  it('names the company, links to the choice page, and asks for nothing else', () => {
    const mail = composeConfirmEmail('Docredi', 'Acme <Care>', 'https://app.example.com/email/confirm/t');
    expect(mail.subject).toBe('Please confirm: reminder emails from Docredi');
    expect(mail.text).toContain('Acme <Care> would like to send compliance reminder emails');
    expect(mail.text).toContain('Confirm or decline: https://app.example.com/email/confirm/t');
    expect(mail.html).toContain('Acme &lt;Care&gt;');
    expect(mail.text).not.toMatch(/password:|sign in/i);
  });
});

describe('extra headers on Resend emails', () => {
  it('passes List-Unsubscribe headers through to Resend', async () => {
    const { fetch, requests } = fakeFetch(200, { id: 'em_1' });
    await new ResendEmailSender('k', 'f@example.com', fetch).send({
      to: 'a@example.com',
      subject: 's',
      text: 't',
      html: 'h',
      idempotencyKey: 'i',
      headers: { 'List-Unsubscribe': '<https://x/one-click>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    });
    const body = JSON.parse(String(requests[0]!.init.body));
    expect(body.headers).toEqual({ 'List-Unsubscribe': '<https://x/one-click>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });
  });
});
