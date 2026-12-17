/**
 * team-invite-email.ts — writes the email that invites someone (usually
 * office staff) to join a company's dashboard as an admin or a viewer.
 * The app sends it when an owner presses "Email the invite" on the Team
 * card in Settings. The worker invite (invite-email.ts) is a different
 * email: that one is for staff seeing their OWN records.
 *
 * RULES FOR THE WORDING (same as invite-email.ts)
 *   - Short and plain: who invited them, what they will be able to do,
 *     which email address they must use, the link, and how long it works.
 *   - Never ask for a password or code in the email itself (security
 *     baseline, "Messaging").
 *   - The company name is typed by customers, so it is escaped before it
 *     goes into HTML.
 *   English only for now, like the other emails.
 */
import { escapeHtml, type EmailContent } from '../reminders/messages.js';

/** The two roles an owner can invite someone into. */
export type TeamRole = 'admin' | 'viewer';

/** What the team invite email needs to know. */
export interface TeamInviteEmailInput {
  /** The company the person is invited into, e.g. "Maple Care LLC". */
  companyName: string;
  /** admin (add and change records) or viewer (read only). */
  role: TeamRole;
  /** The address the invite was sent to; they must log in with it. */
  email: string;
  /** The one-time link, e.g. https://docredi.com/join/team?code=... */
  link: string;
  /** How many days the link keeps working. */
  validDays: number;
  /** The product name shown in the email, e.g. "Docredi". */
  brand: string;
}

/**
 * roleSentence — takes a role, returns a plain sentence saying what it lets
 * someone do. Shared with the Settings page so the words always match.
 */
export function roleSentence(role: TeamRole): string {
  return role === 'admin'
    ? 'As an admin you can add and update records and their documents.'
    : 'As a viewer you can see everything, but not change anything.';
}

/**
 * composeTeamInviteEmail — the team invite email, as plain text and HTML.
 * Takes: the details above. Returns: subject line, plain text and HTML.
 * Pure function (no sending, no clock), so it is easy to test.
 */
export function composeTeamInviteEmail(input: TeamInviteEmailInput): EmailContent {
  const { companyName, role, email, link, validDays, brand } = input;
  const dayWord = `${validDays} day${validDays === 1 ? '' : 's'}`;
  const roleWord = role === 'admin' ? 'an admin' : 'a viewer';

  const subject = `${companyName} invited you to join their team on ${brand}`;
  const intro = `${companyName} uses ${brand} to keep track of trainings, certificates and renewals. They invited you to join their dashboard as ${roleWord}.`;
  const what = roleSentence(role);
  const howTo = `Open the link below and log in, or create an account, using this email address: ${email}. The invite only works for that address.`;
  const expiry = `The link works once and stops working after ${dayWord}. If it has run out, ask ${companyName} for a new one.`;
  const safety = 'We never ask for passwords or codes by email. If you were not expecting this, you can ignore it.';

  const text = ['Hello,', '', intro, what, '', howTo, link, '', expiry, '', safety].join('\n');
  const html = [
    '<p>Hello,</p>',
    `<p>${escapeHtml(intro)} ${escapeHtml(what)}</p>`,
    `<p>${escapeHtml(howTo)}</p>`,
    `<p><a href="${escapeHtml(link)}">Accept the invite</a></p>`,
    `<p>${escapeHtml(expiry)}</p>`,
    `<p style="color:#555;font-size:12px">${escapeHtml(safety)}</p>`,
  ].join('\n');

  return { subject, text, html };
}
