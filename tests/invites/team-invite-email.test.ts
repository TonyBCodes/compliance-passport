/**
 * team-invite-email.test.ts — the words of the email that invites someone
 * to a company's dashboard as an admin or viewer.
 * Pure text checks: nothing is sent, no keys are needed.
 */
import { describe, expect, it } from 'vitest';
import { composeTeamInviteEmail } from '../../src/invites/team-invite-email.js';

const BASE = {
  companyName: 'Maple Care LLC',
  role: 'admin' as const,
  email: 'office@maplecare.example',
  link: 'https://docredi.com/join/team?code=abc123abc123abc123abc123',
  validDays: 7,
  brand: 'Docredi',
};

describe('team invite email', () => {
  it('says who invited them, as what, the link and how long it works', () => {
    const email = composeTeamInviteEmail(BASE);
    expect(email.subject).toBe('Maple Care LLC invited you to join their team on Docredi');
    expect(email.text).toContain('as an admin');
    expect(email.text).toContain('add and update');
    expect(email.text).toContain(BASE.link);
    expect(email.text).toContain('after 7 days');
    expect(email.html).toContain(`href="${BASE.link}"`);
  });

  it('tells them which email address they must log in with', () => {
    const email = composeTeamInviteEmail(BASE);
    expect(email.text).toContain('using this email address: office@maplecare.example');
  });

  it('describes a viewer as read only', () => {
    const email = composeTeamInviteEmail({ ...BASE, role: 'viewer' });
    expect(email.text).toContain('as a viewer');
    expect(email.text).toContain('not change anything');
  });

  it('never asks for a password or code by email', () => {
    const email = composeTeamInviteEmail(BASE);
    expect(email.text).toContain('We never ask for passwords or codes by email.');
  });

  it('escapes a company name that looks like HTML', () => {
    const email = composeTeamInviteEmail({ ...BASE, companyName: '<script>x</script>' });
    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('&lt;script&gt;');
  });
});
