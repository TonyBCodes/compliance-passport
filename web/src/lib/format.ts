/**
 * format.ts — small helpers that turn stored values into friendly text.
 *
 * Kept free of any server or engine code so the tests
 * (tests/format.test.ts) can run them directly.
 */

/** The engine's statuses (same list as src/engine/types.ts). */
export type Status =
  | 'not_applicable'
  | 'met'
  | 'upcoming'
  | 'expiring_soon'
  | 'not_evaluated'
  | 'needs_review'
  | 'blocked'
  | 'missing'
  | 'expired';

/**
 * Words and colors for each status, worst last. "tone" picks the color:
 * good (green), info (blue), warn (amber), bad (red), muted (grey).
 */
export const STATUS_INFO: Record<Status, { label: string; tone: 'good' | 'info' | 'warn' | 'bad' | 'muted'; severity: number }> = {
  not_applicable: { label: "Doesn't apply", tone: 'muted', severity: 0 },
  met: { label: 'Good', tone: 'good', severity: 1 },
  upcoming: { label: 'Not due yet', tone: 'info', severity: 2 },
  expiring_soon: { label: 'Expiring soon', tone: 'warn', severity: 3 },
  not_evaluated: { label: "Can't check yet", tone: 'muted', severity: 4 },
  needs_review: { label: 'Needs review', tone: 'warn', severity: 5 },
  blocked: { label: 'Blocked', tone: 'bad', severity: 6 },
  missing: { label: 'Missing', tone: 'bad', severity: 7 },
  expired: { label: 'Expired', tone: 'bad', severity: 8 },
};

/** Statuses an owner should act on, shown in "Needs attention". */
export const ATTENTION_STATUSES: Status[] = ['expired', 'missing', 'blocked', 'needs_review', 'expiring_soon'];

/**
 * worstStatus — takes a list of statuses, returns the most serious one
 * ("not_applicable" for an empty list). Used for one-word summaries.
 */
export function worstStatus(statuses: Status[]): Status {
  let worst: Status = 'not_applicable';
  for (const s of statuses) if (STATUS_INFO[s].severity > STATUS_INFO[worst].severity) worst = s;
  return worst;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * formatDate — takes a calendar date "YYYY-MM-DD" (or null), returns
 * "Jan 31, 2028" (or "—"). Calendar dates have no time zone, so this never
 * shifts a day the way new Date("2028-01-31") can.
 */
export function formatDate(date: string | null | undefined): string {
  if (!date) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return date;
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}`;
}

/**
 * formatMoment — takes a moment in time (ISO text from the database),
 * returns it in US Eastern time, e.g. "Dec 15, 2026, 9:41 PM ET"
 * (house rule 8: show times to the owner in New York time).
 */
export function formatMoment(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const text = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(d);
  return `${text} ET`;
}

/**
 * relativeDays — takes a day count (from the engine's days_until_expiry),
 * returns friendly words: "in 12 days", "today", "3 days ago".
 */
export function relativeDays(days: number | null | undefined): string {
  if (days === null || days === undefined) return '';
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  return days > 0 ? `in ${days} days` : `${-days} days ago`;
}

/**
 * humanize — takes an id like "direct_care_staff" or "start_operating",
 * returns "Direct care staff" / "Start operating" for labels where the
 * rule pack gives no nicer name.
 */
export function humanize(id: string): string {
  const words = id.replace(/[._-]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Plain-English names for the document pipeline's statuses (documents.status). */
export const DOCUMENT_STATUS_LABELS: Record<string, string> = {
  rejected_file: 'File refused',
  rejected_malware: 'Refused by virus scan',
  scan_failed: 'Could not be scanned',
  awaiting_extraction: 'Reading dates',
  awaiting_review: 'Waiting for review',
  verified: 'Approved',
  rejected: 'Rejected',
  expired_unreviewed: 'Expired before review',
};

/**
 * friendlyReason — takes one of the engine's reason sentences, returns it
 * with internal record ids (long codes) replaced by plain words, e.g.
 * "Credential a0eb… ends on 2027-01-05" -> "The record on file ends on 2027-01-05".
 */
export function friendlyReason(reason: string): string {
  return reason.replace(/\b[Cc]redential [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'The record on file');
}
