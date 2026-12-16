/**
 * invite-email.ts — writes the email that invites a staff member to sign
 * in and see their own records. The app sends it when an owner or admin
 * presses "Email the invite" on a staff record that has the person's own
 * email saved.
 *
 * RULES FOR THE WORDING (same as the reminder emails, messages.ts)
 *   - Short and plain: who invited them, what they will be able to do,
 *     the link, and how long it works.
 *   - Never ask for a password or code in the email itself (security
 *     baseline, "Messaging"). The person picks their own password on our
 *     site after opening the link.
 *   - Names typed by customers (the person's name, the company name) are
 *     escaped before going into HTML, so a name like "<script>" shows as
 *     text instead of running.
 *   English only for now, like the reminders.
 */
import { escapeHtml, type EmailContent } from '../reminders/messages.js';

/** What the invite email needs to know. */
export interface InviteEmailInput {
  /** The staff member's name as the company typed it, e.g. "Jane D." */
  personName: string;
  /** The company that sent the invite, e.g. "Maple Care LLC". */
  companyName: string;
  /** The one-time join link, e.g. https://docredi.com/join?code=... */
  link: string;
  /** How many days the link keeps working. */
  validDays: number;
  /** The product name shown in the email, e.g. "Docredi". */
  brand: string;
}

/**
 * composeInviteEmail — the invite email, as plain text and HTML.
 * Takes: the details above. Returns: subject line, plain text and HTML.
 * Pure function (no sending, no clock), so it is easy to test.
 */
export function composeInviteEmail(input: InviteEmailInput): EmailContent {
  const { personName, companyName, link, validDays, brand } = input;
  const dayWord = `${validDays} day${validDays === 1 ? '' : 's'}`;

  const subject = `${companyName} invited you to ${brand}`;
  const greeting = `Hi ${personName},`;
  const intro = `${companyName} uses ${brand} to keep track of staff trainings and certificates. They invited you to sign in so you can see where your own records stand and upload your renewed cards.`;
  const howTo = 'Open the link below. If you are new, you will make a password on our site. If you already have an account, just log in.';
  const expiry = `The link works once and stops working after ${dayWord}. If it has run out, ask ${companyName} for a new one.`;
  const safety = `We never ask for passwords or codes by email. If you were not expecting this, you can ignore it.`;

  const text = [greeting, '', intro, '', howTo, link, '', expiry, '', safety].join('\n');
  const html = [
    `<p>${escapeHtml(greeting)}</p>`,
    `<p>${escapeHtml(intro)}</p>`,
    `<p>${escapeHtml(howTo)}</p>`,
    `<p><a href="${escapeHtml(link)}">Accept the invite and sign in</a></p>`,
    `<p>${escapeHtml(expiry)}</p>`,
    `<p style="color:#555;font-size:12px">${escapeHtml(safety)}</p>`,
  ].join('\n');

  return { subject, text, html };
}
