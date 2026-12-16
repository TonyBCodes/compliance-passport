/**
 * invite-email.test.ts — the words of the sign-in invite email.
 * Pure text checks: nothing is sent, no keys are needed.
 */
import { describe, expect, it } from 'vitest';
import { composeInviteEmail } from '../../src/invites/invite-email.js';

const BASE = {
  personName: 'Jane D.',
  companyName: 'Maple Care LLC',
  link: 'https://docredi.com/join?code=abc123abc123abc123abc123',
  validDays: 7,
  brand: 'Docredi',
};

describe('invite email', () => {
  it('says who invited them, gives the link and says how long it works', () => {
    const email = composeInviteEmail(BASE);
    expect(email.subject).toBe('Maple Care LLC invited you to Docredi');
    expect(email.text).toContain('Hi Jane D.,');
    expect(email.text).toContain(BASE.link);
    expect(email.text).toContain('after 7 days');
    expect(email.html).toContain(`href="${BASE.link}"`);
  });

  it('never asks for a password or code by email', () => {
    const email = composeInviteEmail(BASE);
    expect(email.text).toContain('We never ask for passwords or codes by email.');
    expect(email.text).not.toMatch(/reply with|send us your/i);
  });

  it('uses "1 day" for a one-day link', () => {
    expect(composeInviteEmail({ ...BASE, validDays: 1 }).text).toContain('after 1 day.');
  });

  it('escapes customer-typed names in the HTML so they cannot run as code', () => {
    const email = composeInviteEmail({ ...BASE, personName: '<script>x</script>', companyName: 'A & B "Care"' });
    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('&lt;script&gt;');
    expect(email.html).toContain('A &amp; B &quot;Care&quot;');
    // Plain text is not HTML, so it keeps the name as typed.
    expect(email.text).toContain('Hi <script>x</script>,');
  });
});
