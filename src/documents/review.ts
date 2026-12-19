/**
 * review.ts — the human step: a person approves or rejects an upload.
 *
 * WHY THIS IS THE ONLY WAY AN UPLOAD COUNTS
 *   The AI worker's answer is a suggestion. Here a signed-in person looks
 *   at the document and the suggestion, corrects anything wrong, and
 *   approves. Only then is a credential created, with review_status
 *   "verified" and verification level 3 ("Reviewed by a person"), capped
 *   at the source's maximum from the rule pack. The database enforces the
 *   same rule (app.guard_document_review), so even a bug here could not
 *   let the server approve on its own.
 *
 * AFTER THE DECISION (owner decision, Dec 14, 2026 ET: keep originals so
 * they can be shown and printed for inspections)
 *   - Approved: the original is KEPT, encrypted, for as long as the rule
 *     pack's document_retention says (Michigan AFC staff records: 2 years
 *     after employment ends), then deleted by purgeExpiredOriginals.
 *     It is deleted straight away instead when the pack says never to keep
 *     that kind of document (driver's license images, background-check
 *     reports: house rule 5), or when the reviewer reports that an ID or
 *     account number is visible on it (then a covered copy can be uploaded).
 *   - Rejected: the original is deleted straight away.
 *   The credential row keeps the dates, the issuer, who approved it and
 *   when; the documents row keeps the file's fingerprint (sha256) as proof
 *   of what was reviewed, even after the file is gone.
 *
 * FIXING A MISTAKE (owner ask, Dec 18, 2026 ET)
 *   - undoApproval: the upload goes back to the review queue and its
 *     credential is marked "rejected", so it stops counting at once.
 *   - changeApproval: the upload is moved to another requirement (or its
 *     dates fixed). A new verified credential replaces the old one, which
 *     is marked "rejected".
 *   Nothing is deleted: rejected credentials stay for the audit trail.
 *   The database enforces the same rules (app.guard_document_review in
 *   20261226000000_upload_purpose_and_undo_approval.sql).
 *
 * IN PRODUCTION
 *   The approve/reject updates run as the signed-in reviewer (so row-level
 *   security and the trigger see who they are). Deleting the stored file
 *   and clearing storage_path run as the server, because reviewers have no
 *   access to storage or to that column.
 */
import { isIsoDate, todayIn } from '../engine/dates.js';
import { documentRetentionFor, retainUntil, type LoadedPack } from '../engine/index.js';
import { candidatesFor } from '../extraction/candidates.js';
import type { DocumentRecord, DocumentRepository, DocumentStore } from './ports.js';

/** The values the reviewer confirms (pre-filled from the AI suggestion). */
export interface ReviewedValues {
  credential_type: string;
  issuer_name: string | null;
  issued_on: string | null;
  expires_on: string | null;
  /** The issuer's time zone, so the dates keep their meaning (house rule 8). */
  issuer_time_zone: string;
  /** Which of the pack's evidence sources this upload is, e.g. uploaded_certificate. */
  source_id: string;
}

export interface ReviewDeps {
  repo: DocumentRepository;
  store: DocumentStore;
  now?: () => Date;
}

/**
 * Dates for retention are counted in UTC. At worst a file is deleted a few
 * hours later than the exact local day, which is the safe direction.
 */
const RETENTION_ZONE = 'UTC';

/** "Reviewed by a person" in the pack's verification levels (schema.ts). */
const REVIEWED_BY_PERSON = 3;

/** A reviewer's mistake we can explain (wrong type, bad date...). */
export class ReviewError extends Error {}

/** isTimeZone — true if the text is a time zone this computer knows, e.g. America/Detroit. */
function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * loadPendingDocument — fetches a document and checks a person may decide it now.
 * Throws a ReviewError if there is no reviewer, no such document, or it is
 * not waiting for review.
 */
async function loadPendingDocument(repo: DocumentRepository, documentId: string, reviewerUserId: string): Promise<DocumentRecord> {
  if (!reviewerUserId) throw new ReviewError('A signed-in person must make this decision.');
  const doc = await repo.getDocument(documentId);
  if (!doc) throw new ReviewError(`Document ${documentId} not found.`);
  if (doc.status !== 'awaiting_review') {
    throw new ReviewError(`Only an upload awaiting review can be decided (this one is ${doc.status}).`);
  }
  return doc;
}

/**
 * checkReviewedValues — makes sure the reviewer's values fit the rule pack.
 *
 * Takes: the pack, the subject's kind and the values. Returns: the
 * verification level the new credential gets. Throws ReviewError with a
 * plain reason otherwise.
 * Rules (all from the pack, none hard-coded: house rule 3):
 *   - the credential type is one the pack expects for this kind of subject
 *   - the source is in the pack, and at least one requirement this
 *     credential can satisfy accepts that source
 *   - dates are real dates, and the end is not before the start
 */
export function checkReviewedValues(pack: LoadedPack, subjectKind: string, values: ReviewedValues): number {
  const allowedTypes = candidatesFor(pack, subjectKind).map((c) => c.credential_type);
  if (!allowedTypes.includes(values.credential_type)) {
    throw new ReviewError(`"${values.credential_type}" is not a credential type this rule pack expects for a ${subjectKind}.`);
  }

  const source = pack.pack.sources.find((s) => s.id === values.source_id);
  if (!source) throw new ReviewError(`"${values.source_id}" is not an evidence source in this rule pack.`);
  // Requirements this credential can satisfy: its own, plus any that list
  // it under also_satisfied_by (reciprocity or a combined card).
  const satisfiable = pack.pack.requirements.filter(
    (r) => (r.credential_type ?? r.id) === values.credential_type || r.also_satisfied_by.includes(values.credential_type),
  );
  const acceptedSomewhere = satisfiable.some((r) => r.evidence.sources.includes(source.id));
  if (!acceptedSomewhere) {
    throw new ReviewError(`No requirement accepts "${source.id}" as proof of "${values.credential_type}".`);
  }

  for (const [label, date] of [
    ['issue date', values.issued_on],
    ['end date', values.expires_on],
  ] as const) {
    if (date !== null && !isIsoDate(date)) throw new ReviewError(`The ${label} must be a real date written YYYY-MM-DD.`);
  }
  if (values.issued_on && values.expires_on && values.expires_on < values.issued_on) {
    throw new ReviewError('The end date is before the issue date.');
  }
  if (!isTimeZone(values.issuer_time_zone)) throw new ReviewError(`"${values.issuer_time_zone}" is not a known time zone.`);

  // A person looked at it, but never above what the source can support.
  return Math.min(REVIEWED_BY_PERSON, source.max_verification_level);
}

/**
 * deleteOriginal — removes the stored file and records that it is gone.
 * Runs as the server in production (see the note at the top).
 */
async function deleteOriginal(deps: ReviewDeps, doc: DocumentRecord): Promise<void> {
  if (doc.storage_path) await deps.store.delete(doc.storage_path);
  await deps.repo.updateDocument(doc.id, { storage_path: null, original_deleted_at: deps.now?.() ?? new Date() });
}

/**
 * approveUpload — a person accepts an upload; a verified credential is created.
 *
 * Takes: the dependencies and { documentId, reviewerUserId, pack,
 * subjectKind, values, note }. Returns: the new credential's id and the
 * list of fields where the reviewer changed the AI's suggestion (worth
 * tracking: it shows how often the worker is wrong).
 */
export async function approveUpload(
  deps: ReviewDeps,
  args: {
    documentId: string;
    reviewerUserId: string;
    pack: LoadedPack;
    subjectKind: string;
    values: ReviewedValues;
    /**
     * The reviewer's answer to "Is a Social Security, driver's license,
     * state ID, bank or card number visible on this document?" (the AI's
     * guess pre-fills it). true = the original is not kept.
     */
    sensitiveNumbersVisible: boolean;
    note?: string;
  },
): Promise<{ credential_id: string; corrected_fields: string[]; original_kept: boolean; retain_until: string | null }> {
  const doc = await loadPendingDocument(deps.repo, args.documentId, args.reviewerUserId);
  const level = checkReviewedValues(args.pack, args.subjectKind, args.values);

  // Which suggested values did the person change?
  const suggestion = (await deps.repo.latestExtraction(doc.id))?.fields ?? null;
  const corrected_fields = (['credential_type', 'issuer_name', 'issued_on', 'expires_on'] as const).filter(
    (field) => (suggestion?.[field] ?? null) !== args.values[field],
  );

  const { id: credential_id } = await deps.repo.insertCredential({
    company_id: doc.company_id,
    subject_id: doc.subject_id,
    credential_type: args.values.credential_type,
    issuer_name: args.values.issuer_name,
    issued_on: args.values.issued_on,
    expires_on: args.values.expires_on,
    issuer_time_zone: args.values.issuer_time_zone,
    source_id: args.values.source_id,
    verification_level: level,
    review_status: 'verified',
    created_by: args.reviewerUserId,
  });
  await deps.repo.updateDocument(doc.id, {
    status: 'verified',
    reviewed_by: args.reviewerUserId,
    reviewed_at: deps.now?.() ?? new Date(),
    review_note: args.note ?? null,
    credential_id,
  });

  const kept = await applyRetention(deps, doc, args.pack, args.subjectKind, args.values, args.sensitiveNumbersVisible);
  return { credential_id, corrected_fields, ...kept };
}

/**
 * applyRetention — after an approval (or a change to one), decides whether
 * the original file is kept for inspections, and until when, or deleted now.
 * (See the top of this file for the rules.)
 *
 * Takes: the dependencies, the document, the pack, the subject's kind, the
 * approved values and the "ID number visible" answer. Returns: whether the
 * original is kept and the last day it is kept (null = until an event, or
 * not kept).
 */
async function applyRetention(
  deps: ReviewDeps,
  doc: DocumentRecord,
  pack: LoadedPack,
  subjectKind: string,
  values: ReviewedValues,
  sensitiveNumbersVisible: boolean,
): Promise<{ original_kept: boolean; retain_until: string | null }> {
  // Already gone (e.g. deleted at the first approval): nothing to decide.
  if (!doc.storage_path) return { original_kept: false, retain_until: null };
  const rule = documentRetentionFor(pack, subjectKind, values.credential_type);
  if (!rule.keep || sensitiveNumbersVisible) {
    await deleteOriginal(deps, doc);
    return { original_kept: false, retain_until: null };
  }
  const now = deps.now?.() ?? new Date();
  const until = retainUntil(rule, {
    issued_on: values.issued_on,
    approved_on: todayIn(RETENTION_ZONE, now),
    event_on: typeof rule.counted_from === 'object' ? await deps.repo.subjectEventDate(doc.subject_id, rule.counted_from.event) : null,
  });
  await deps.repo.updateDocument(doc.id, { retention_rule: rule, retain_until: until });
  return { original_kept: true, retain_until: until };
}

/**
 * loadApprovedDocument — fetches a document and checks its approval can be
 * undone or changed now. Throws a ReviewError otherwise.
 */
async function loadApprovedDocument(repo: DocumentRepository, documentId: string, reviewerUserId: string): Promise<DocumentRecord> {
  if (!reviewerUserId) throw new ReviewError('A signed-in person must make this change.');
  const doc = await repo.getDocument(documentId);
  if (!doc) throw new ReviewError(`Document ${documentId} not found.`);
  if (doc.status !== 'verified') {
    throw new ReviewError(`Only an approved upload can be undone or changed (this one is ${doc.status}).`);
  }
  return doc;
}

/**
 * undoApproval — a person takes back an approval made by mistake.
 *
 * Takes: the dependencies and { documentId, reviewerUserId, reason }.
 * Returns: nothing. The credential the approval created is marked
 * "rejected" (it stops counting straight away; the row is kept for the
 * audit trail), and the upload goes back to the review queue with a fresh
 * 30 days before the "nobody reviewed it" clean-up. The kept original, if
 * any, stays, so it can be looked at again. If the original was already
 * deleted (for example an ID number was visible), the reviewer can still
 * approve again from the values, or reject it.
 */
export async function undoApproval(
  deps: ReviewDeps,
  args: { documentId: string; reviewerUserId: string; reason: string },
): Promise<void> {
  const doc = await loadApprovedDocument(deps.repo, args.documentId, args.reviewerUserId);
  const reason = args.reason.trim();
  if (!reason) throw new ReviewError('Please say why the approval is being undone.');
  if (doc.credential_id) await deps.repo.rejectCredential(doc.credential_id);
  await deps.repo.updateDocument(doc.id, {
    status: 'awaiting_review',
    credential_id: null,
    reviewed_by: null,
    reviewed_at: null,
    // Kept short to fit the column (500 characters).
    review_note: `Approval undone: ${reason}`.slice(0, 500),
    retention_rule: null,
    retain_until: null,
    returned_to_review_at: deps.now?.() ?? new Date(),
  });
}

/**
 * changeApproval — a person moves an approved upload to another
 * requirement, or fixes its dates or issuer, in one step.
 *
 * Takes: the same arguments as approveUpload. Returns: the new
 * credential's id and whether the original is still kept.
 * Why one step instead of "undo then approve again": the requirement never
 * flips to "missing" in between, and nobody has to find the upload in the
 * queue again. The new values are checked against the rule pack exactly
 * like a first approval; the old credential is marked "rejected".
 * Retention is worked out again for the new credential type, so moving an
 * upload to a type the pack says never to keep deletes the original.
 */
export async function changeApproval(
  deps: ReviewDeps,
  args: {
    documentId: string;
    reviewerUserId: string;
    pack: LoadedPack;
    subjectKind: string;
    values: ReviewedValues;
    sensitiveNumbersVisible: boolean;
    note?: string;
  },
): Promise<{ credential_id: string; original_kept: boolean; retain_until: string | null }> {
  const doc = await loadApprovedDocument(deps.repo, args.documentId, args.reviewerUserId);
  const level = checkReviewedValues(args.pack, args.subjectKind, args.values);

  const { id: credential_id } = await deps.repo.insertCredential({
    company_id: doc.company_id,
    subject_id: doc.subject_id,
    credential_type: args.values.credential_type,
    issuer_name: args.values.issuer_name,
    issued_on: args.values.issued_on,
    expires_on: args.values.expires_on,
    issuer_time_zone: args.values.issuer_time_zone,
    source_id: args.values.source_id,
    verification_level: level,
    review_status: 'verified',
    created_by: args.reviewerUserId,
  });
  if (doc.credential_id) await deps.repo.rejectCredential(doc.credential_id);
  const updated = await deps.repo.updateDocument(doc.id, {
    reviewed_by: args.reviewerUserId,
    reviewed_at: deps.now?.() ?? new Date(),
    review_note: args.note ?? doc.review_note,
    credential_id,
  });
  const kept = await applyRetention(deps, updated, args.pack, args.subjectKind, args.values, args.sensitiveNumbersVisible);
  return { credential_id, ...kept };
}

/**
 * rejectUpload — a person refuses an upload (wrong document, unreadable,
 * looks altered...). No credential is created and the file is deleted.
 * Takes: the dependencies and { documentId, reviewerUserId, reason }.
 */
export async function rejectUpload(
  deps: ReviewDeps,
  args: { documentId: string; reviewerUserId: string; reason: string },
): Promise<void> {
  const doc = await loadPendingDocument(deps.repo, args.documentId, args.reviewerUserId);
  await deps.repo.updateDocument(doc.id, {
    status: 'rejected',
    reviewed_by: args.reviewerUserId,
    reviewed_at: deps.now?.() ?? new Date(),
    rejection_reason: args.reason.slice(0, 300),
  });
  await deleteOriginal(deps, doc);
}

/**
 * purgeExpiredOriginals — deletes kept originals whose retention period is over.
 *
 * Takes: the dependencies. Returns: how many originals were deleted.
 * Run daily by the scheduler. For a rule counted from an event (e.g.
 * employment_end), it also checks whether that event has now been
 * recorded and, if so, sets the deletion date. A file whose rule is
 * missing or says "don't keep" is deleted (fail towards holding less).
 */
export async function purgeExpiredOriginals(deps: ReviewDeps): Promise<number> {
  const today = todayIn(RETENTION_ZONE, deps.now?.() ?? new Date());
  let deleted = 0;
  for (const doc of await deps.repo.listKeptOriginals()) {
    const rule = doc.retention_rule;
    let until = doc.retain_until;
    if (rule?.keep && until === null && typeof rule.counted_from === 'object') {
      const eventOn = await deps.repo.subjectEventDate(doc.subject_id, rule.counted_from.event);
      if (!eventOn) continue; // e.g. still employed: keep
      until = retainUntil(rule, { issued_on: null, approved_on: today, event_on: eventOn });
      await deps.repo.updateDocument(doc.id, { retain_until: until });
    }
    // "Keep until" includes that day; delete from the day after.
    if (!rule?.keep || (until !== null && until < today)) {
      await deleteOriginal(deps, doc);
      deleted += 1;
    }
  }
  return deleted;
}

/**
 * purgeUnreviewed — deletes originals nobody reviewed in time.
 *
 * Takes: the dependencies and how many days an upload may wait (default
 * 30). Returns: how many uploads were purged. Run daily by the scheduler.
 * Why: an upload nobody looks at should not sit in storage forever.
 * The row stays, marked expired_unreviewed, so the person can see what
 * happened and upload again.
 */
export async function purgeUnreviewed(deps: ReviewDeps, maxDaysPending = 30): Promise<number> {
  const now = deps.now?.() ?? new Date();
  const cutoff = new Date(now.getTime() - maxDaysPending * 24 * 60 * 60 * 1000);
  // "Waiting since" restarts when an approval is undone (see ports.ts).
  const stale = await deps.repo.listDocuments({ statuses: ['awaiting_extraction', 'awaiting_review'], waitingBefore: cutoff });
  for (const doc of stale) {
    await deps.repo.updateDocument(doc.id, { status: 'expired_unreviewed' });
    await deleteOriginal(deps, doc);
  }
  return stale.length;
}
