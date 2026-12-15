/**
 * messages.ts — writes the words of each reminder, for email and for text.
 *
 * RULES FOR THE WORDING
 *   - Short and plain. Say what, whose, when, and what to do.
 *   - Never ask for a password, code or document in the message itself
 *     (security baseline, "Messaging"); the link opens the app, where the
 *     person signs in.
 *   - Texts carry as little personal detail as possible: the subject's
 *     short display name and the requirement's name only.
 *   - Names typed by customers are escaped before going into HTML, so a
 *     name like "<script>" shows as text instead of running.
 *   English only for now; language packs are model v1 change 9.
 */
import type { PlannedReminder } from './plan.js';

/** The finished email. */
export interface EmailContent {
  subject: string;
  text: string;
  html: string;
}

/**
 * formatDate — "2027-01-31" becomes "Jan 31, 2027".
 * The date is a calendar date, so it is formatted in UTC to stop the
 * server's own time zone from shifting it a day.
 */
export function formatDate(date: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' }).format(
    new Date(`${date}T00:00:00Z`),
  );
}

/** escapeHtml — makes customer-typed text safe to put inside HTML. */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** dayWord — "1 day" or "7 days". */
function dayWord(n: number): string {
  return `${n} day${n === 1 ? '' : 's'}`;
}

/**
 * headline — the one sentence every reminder is built around.
 * Examples:
 *   CPR for Jane D. ends on Jan 31, 2027 (7 days left).
 *   CPR for Jane D. expired: its last good day was Jan 31, 2027.
 *   Food safety training for Jane D. is due by Mar 1, 2027 (14 days left).
 *   Food safety training for Jane D. is overdue: it was due by Mar 1, 2027.
 */
export function headline(r: PlannedReminder): string {
  const what = `${r.requirement_name} for ${r.subject.display_name}`;
  const when = formatDate(r.date_shown);
  if (r.days_left <= 0) {
    return r.kind === 'ends' ? `${what} expired: its last good day was ${when}.` : `${what} is overdue: it was due by ${when}.`;
  }
  return r.kind === 'ends'
    ? `${what} ends on ${when} (${dayWord(r.days_left)} left).`
    : `${what} is due by ${when} (${dayWord(r.days_left)} left).`;
}

/**
 * composeSms — the text message. Kept short to fit in one or two SMS
 * segments. "Reply STOP" is required by US carriers; Twilio then blocks
 * further messages to that number on its own.
 */
export function composeSms(r: PlannedReminder, link: string, brand: string): string {
  return `${brand}: ${headline(r)} Open: ${link} Reply STOP to opt out.`;
}

/**
 * composeEmail — the email, as plain text and HTML.
 * Takes: the planned reminder, the signed link and the brand name.
 */
export function composeEmail(r: PlannedReminder, link: string, brand: string): EmailContent {
  const line = headline(r);
  const lapsed = r.days_left <= 0;
  const subject = lapsed ? `Action needed: ${line}` : `Reminder: ${line}`;
  const action = lapsed
    ? 'Upload the renewed document as soon as you have it.'
    : 'When the renewal is done, upload the new document so we can update the record.';
  const text = [
    line,
    '',
    action,
    `Open ${brand}: ${link}`,
    '',
    'You will be asked to sign in. We never ask for passwords or codes by email.',
  ].join('\n');
  const html = [
    `<p>${escapeHtml(line)}</p>`,
    `<p>${escapeHtml(action)}</p>`,
    `<p><a href="${escapeHtml(link)}">Open ${escapeHtml(brand)}</a></p>`,
    `<p style="color:#555;font-size:12px">You will be asked to sign in. We never ask for passwords or codes by email.</p>`,
  ].join('\n');
  return { subject, text, html };
}
