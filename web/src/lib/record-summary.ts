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
  /**
   * Total documents (owner's ask, Dec 18, 2026 ~10:14 PM ET): every record
   * on file plus every upload that did not become one of those records
   * (waiting, rejected, refused...). An approved upload and the record it
   * created are the same document, so it is counted once.
   */
  totalDocuments: number;
}

/**
 * summarizeRecord — adds up one record's statuses, records and uploads.
 *
 * Takes: the engine's results (status per requirement), the record's
 * credentials (review_status and replaced_by) and its uploads (status, and
 * the credential an approved upload created).
 * Returns: the counts above.
 */
export function summarizeRecord(
  results: { status: Status }[],
  credentials: { review_status: string; replaced_by: string | null }[],
  documents: { status: string; credential_id?: string | null }[],
): RecordSummary {
  // Uploads behind a record on file are already counted as that record.
  const uploadsWithoutRecord = documents.filter((d) => !(d.status === 'verified' && d.credential_id)).length;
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
    totalDocuments: 0,
  };
  summary.totalDocuments = summary.recordsOnFile + uploadsWithoutRecord;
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
