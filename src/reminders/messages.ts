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

// ---------------------------------------------------------------------------
// The daily email: everything due for one person, in ONE message
// ---------------------------------------------------------------------------

/** One line of the daily email: a planned reminder and its signed link. */
export interface DigestItem {
  reminder: PlannedReminder;
  link: string;
}

/** The most lines one email lists; the rest are counted ("and 4 more"). */
export const DIGEST_MAX_LINES = 50;

/**
 * digestSubject — the subject line of the daily email.
 * One item: the same subject as a single reminder ("Reminder: CPR for
 * Jane D. ends on ..."). Several: a count, worst news first, e.g.
 * "Action needed: 2 expired or overdue, 3 coming up". The company's name
 * is deliberately NOT in the subject: it is typed by customers, and a
 * subject line is where a fake "your account" message would try to hide.
 */
export function digestSubject(items: DigestItem[]): string {
  if (items.length === 1) return composeEmail(items[0]!.reminder, items[0]!.link, '').subject;
  const lapsed = items.filter((i) => i.reminder.days_left <= 0).length;
  const coming = items.length - lapsed;
  if (lapsed === 0) return `Reminder: ${coming} renewals coming up`;
  return `Action needed: ${lapsed} expired or overdue${coming > 0 ? `, ${coming} coming up` : ''}`;
}

/**
 * composeDigestEmail — the daily reminder email for one address.
 *
 * Takes:
 *   items        what is due for this address today, already in the order to show
 *   brand        our product name, e.g. "Docredi"
 *   companyName  the customer company the reminders are about (escaped in HTML)
 *   stopLink     the signed "stop these emails" link for this address
 * Returns: subject, plain text and HTML.
 *
 * WHY ONE EMAIL A DAY, NOT ONE PER CARD
 *   A worker missing five trainings, or an office manager watching forty
 *   staff, would otherwise get a pile of emails every morning. One email
 *   with a list is kinder, easier to act on, and keeps us well inside the
 *   daily caps that protect docredi.com's email reputation.
 */
export function composeDigestEmail(items: DigestItem[], brand: string, companyName: string, stopLink: string): EmailContent {
  const shown = items.slice(0, DIGEST_MAX_LINES);
  const more = items.length - shown.length;
  const anyLapsed = items.some((i) => i.reminder.days_left <= 0);
  const intro = `Here is what needs attention for ${companyName}:`;
  const action = anyLapsed
    ? 'Upload each renewed document as soon as you have it.'
    : 'When a renewal is done, upload the new document so the record is updated.';
  const moreLine = more > 0 ? `...and ${more} more. Open ${brand} to see them all.` : null;
  const why = `You get these emails because ${companyName} added this address for ${brand} reminders.`;

  const text = [
    intro,
    '',
    ...shown.flatMap((i) => [`- ${headline(i.reminder)}`, `  Open: ${i.link}`]),
    ...(moreLine ? [moreLine] : []),
    '',
    action,
    'You will be asked to sign in. We never ask for passwords or codes by email.',
    '',
    why,
    `Stop these emails: ${stopLink}`,
  ].join('\n');

  const html = [
    `<p>${escapeHtml(intro)}</p>`,
    '<ul>',
    ...shown.map((i) => `<li>${escapeHtml(headline(i.reminder))} <a href="${escapeHtml(i.link)}">Open</a></li>`),
    '</ul>',
    ...(moreLine ? [`<p>${escapeHtml(moreLine)}</p>`] : []),
    `<p>${escapeHtml(action)}</p>`,
    `<p style="color:#555;font-size:12px">You will be asked to sign in. We never ask for passwords or codes by email.</p>`,
    `<p style="color:#555;font-size:12px">${escapeHtml(why)} <a href="${escapeHtml(stopLink)}">Stop these emails</a></p>`,
  ].join('\n');

  return { subject: digestSubject(items), text, html };
}

/**
 * composeConfirmEmail — the one-off email asking the owner of a new
 * address whether they want a company's reminders.
 *
 * Takes: our brand name, the company's name, and the signed link to the
 * confirmation page. Returns subject, text and HTML.
 *
 * Kept short and free of anything a scammer could use: no record names,
 * no dates, no request to sign in. The link opens a page with two
 * buttons, "Yes" and "No, this is not me"; doing nothing means no emails.
 */
export function composeConfirmEmail(brand: string, companyName: string, confirmLink: string): EmailContent {
  const line = `${companyName} would like to send compliance reminder emails (for example, when a staff training is about to expire) to this address through ${brand}.`;
  const ask = 'Please confirm that you want them. If you did not expect this, ignore this email: nothing will be sent.';
  const text = [line, '', ask, '', `Confirm or decline: ${confirmLink}`, '', 'We never ask for passwords or codes by email.'].join('\n');
  const html = [
    `<p>${escapeHtml(line)}</p>`,
    `<p>${escapeHtml(ask)}</p>`,
    `<p><a href="${escapeHtml(confirmLink)}">Confirm or decline</a></p>`,
    `<p style="color:#555;font-size:12px">We never ask for passwords or codes by email.</p>`,
  ].join('\n');
  return { subject: `Please confirm: reminder emails from ${brand}`, text, html };
}
