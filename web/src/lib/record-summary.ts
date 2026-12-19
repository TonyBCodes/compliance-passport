/**
 * record-summary.ts — counts for the small dashboard at the top of a staff
 * (or home) record and of "My documents": how many requirements are good,
 * expiring soon, expired or missing, and how many uploads are waiting.
 *
 * WHY THIS EXISTS (owner's ask, Fri Dec 18, 2026 ~10:13 PM ET)
 *   "Can the employee page have a dashboard with document counts and
 *   status?" The long list of requirement rows is detailed, but the owner
 *   wants the picture at a glance before scrolling.
 *
 * Statuses come from the engine; this file only adds them up, so no rule
 * lives here (house rule 3). Kept free of server code so
 * tests/record-summary.test.ts can run it directly with node --test.
 */
import type { Status } from './format.ts';

/** The numbers the summary shows. */
export interface RecordSummary {
  /** Requirements that apply (not_applicable ones are never counted). */
  total: number;
  /** met: proven and current. */
  good: number;
  /** upcoming: not due yet (e.g. a new hire still inside their first 30 days). */
  notDueYet: number;
  expiringSoon: number;
  expired: number;
  /** missing or blocked: nothing that counts, and it is due. */
  missing: number;
  /** needs_review or not_evaluated: a person has to look, or a fact is missing. */
  needsAttention: number;
  /** Records on file that count (verified, not replaced). */
  recordsOnFile: number;
  /** Uploads waiting for an owner or admin to review them. */
  uploadsWaiting: number;
  /** Every upload kept in the list, whatever its status. */
  uploadsTotal: number;
}

/**
 * The tiles a person can click to filter the page (owner's ask, Dec 18,
 * 2026 ~10:19 PM ET: "clicking a dashboard box filters the view to show
 * only those items", plus a way to show everything again).
 *   uploads   every requirement that has an upload, and those uploads
 *   review    only uploads waiting for review
 *   good, not_due, expiring, expired, missing   requirements by status
 */
export type SummaryFilter = 'uploads' | 'review' | 'good' | 'not_due' | 'expiring' | 'expired' | 'missing';

/** Every filter, in tile order. */
export const SUMMARY_FILTERS: SummaryFilter[] = ['uploads', 'good', 'not_due', 'expiring', 'expired', 'missing', 'review'];

/** The words shown for each filter ("Showing: Expired"). */
export const FILTER_LABELS: Record<SummaryFilter, string> = {
  uploads: 'Uploaded documents',
  review: 'Uploads to review',
  good: 'Good',
  not_due: 'Not due yet',
  expiring: 'Expiring soon',
  expired: 'Expired',
  missing: 'Missing',
};

/**
 * parseFilter — takes the ?show= value from the address (anything a person
 * could type), returns a known filter or null (= show everything).
 */
export function parseFilter(value: string | null | undefined): SummaryFilter | null {
  return SUMMARY_FILTERS.includes(value as SummaryFilter) ? (value as SummaryFilter) : null;
}

/**
 * statusMatches — takes a requirement's status and a status filter, returns
 * true when the requirement belongs in that tile. Mirrors the counting in
 * summarizeRecord, so a tile's number always equals the rows it shows.
 * The two upload filters are not about status, so they return false here.
 */
export function statusMatches(status: Status, filter: SummaryFilter): boolean {
  switch (filter) {
    case 'good':
      return status === 'met';
    case 'not_due':
      return status === 'upcoming';
    case 'expiring':
      return status === 'expiring_soon';
    case 'expired':
      return status === 'expired';
    case 'missing':
      return status === 'missing' || status === 'blocked';
    default:
      return false;
  }
}

/**
 * documentMatches — takes an upload's status and an upload filter, returns
 * true when the upload belongs in that tile ("uploads" = all of them).
 */
export function documentMatches(status: string, filter: SummaryFilter): boolean {
  if (filter === 'uploads') return true;
  if (filter === 'review') return status === 'awaiting_review' || status === 'awaiting_extraction';
  return false;
}

/** isUploadFilter — true for the two filters about uploads rather than statuses. */
export function isUploadFilter(filter: SummaryFilter): boolean {
  return filter === 'uploads' || filter === 'review';
}

/**
 * summarizeRecord — adds up one record's statuses, records and uploads.
 *
 * Takes: the engine's results (status per requirement), the record's
 * credentials (review_status and replaced_by) and its uploads (status).
 * Returns: the counts above.
 */
export function summarizeRecord(
  results: { status: Status }[],
  credentials: { review_status: string; replaced_by: string | null }[],
  documents: { status: string }[],
): RecordSummary {
  const summary: RecordSummary = {
    total: 0,
    good: 0,
    notDueYet: 0,
    expiringSoon: 0,
    expired: 0,
    missing: 0,
    needsAttention: 0,
    recordsOnFile: credentials.filter((c) => c.review_status === 'verified' && !c.replaced_by).length,
    uploadsWaiting: documents.filter((d) => d.status === 'awaiting_review' || d.status === 'awaiting_extraction').length,
    uploadsTotal: documents.length,
  };
  for (const r of results) {
    if (r.status === 'not_applicable') continue;
    summary.total += 1;
    if (r.status === 'met') summary.good += 1;
    else if (r.status === 'upcoming') summary.notDueYet += 1;
    else if (r.status === 'expiring_soon') summary.expiringSoon += 1;
    else if (r.status === 'expired') summary.expired += 1;
    else if (r.status === 'missing' || r.status === 'blocked') summary.missing += 1;
    else summary.needsAttention += 1; // needs_review, not_evaluated
  }
  return summary;
}

/**
 * percentGood — takes a summary, returns the share of requirements that are
 * good or not due yet (nothing to do), rounded to a whole percent. 100 when
 * nothing applies, so an empty record does not look like a failure.
 */
export function percentGood(s: RecordSummary): number {
  return s.total === 0 ? 100 : Math.round(((s.good + s.notDueYet) / s.total) * 100);
}
