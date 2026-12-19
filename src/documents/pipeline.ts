/**
 * pipeline.ts — what happens to an upload, step by step, until it is
 * waiting for a person to review it.
 *
 *   1. checkFile       is it really a PDF/JPEG/PNG, small enough, no scripts?
 *   2. scan            ClamAV malware scan (fail closed)
 *   3. stripMetadata   remove GPS and other hidden data from photos
 *   4. store           encrypt with the company's key (encryption.ts), save to
 *                      private storage, record the document row
 *   5. extractDates    the isolated AI worker reads the dates and, when the
 *                      uploader said what the document is for, checks
 *                      whether it looks like that ("first check")
 *   6. awaiting_review a person must now approve or reject (review.ts)
 *
 * Nothing in this file can make an upload count toward compliance. It
 * never creates a credential. Only review.ts does that, when a signed-in
 * person approves, and the database enforces the same rule on its own
 * (app.guard_document_review in the phase 2 migration).
 *
 * A refused file is recorded (so the person sees why) but its bytes are
 * never stored.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { DateReader } from '../extraction/claude-reader.js';
import type { ExtractionCandidate } from '../extraction/output-schema.js';
import { decryptDocument, encryptDocument, type KeyProvider } from './encryption.js';
import { checkFile, DEFAULT_FILE_LIMITS, type FileLimits } from './file-checks.js';
import { stripMetadata } from './metadata.js';
import type { DocumentRecord, DocumentRepository, DocumentStore, ExtractionRecord } from './ports.js';
import type { MalwareScanner } from './scanner.js';

/** What the upload step needs from outside. */
export interface UploadDeps {
  repo: DocumentRepository;
  store: DocumentStore;
  scanner: MalwareScanner;
  keys: KeyProvider;
  limits?: FileLimits;
  /** For tests: a fixed clock. */
  now?: () => Date;
}

/** One incoming upload, after the app has checked the user may upload for this subject. */
export interface UploadInput {
  company_id: string;
  subject_id: string;
  uploaded_by: string | null;
  /** The type the browser claimed. Checked against the real bytes. */
  claimed_type: string | null;
  bytes: Uint8Array;
  /**
   * What the uploader said this document is for (a credential type from
   * the rule pack), or null if they did not say. The caller must check it
   * is one of the candidates first; extractDates checks again.
   */
  intended_credential_type?: string | null;
}

/** A blank document row with the fields every outcome shares. */
function baseRecord(input: UploadInput): Omit<DocumentRecord, 'id' | 'created_at'> {
  return {
    company_id: input.company_id,
    subject_id: input.subject_id,
    uploaded_by: input.uploaded_by,
    status: 'rejected_file',
    rejection_reason: null,
    media_type: null,
    size_bytes: input.bytes.length,
    sha256: null,
    storage_path: null,
    scanned_at: null,
    scan_engine: null,
    reviewed_by: null,
    reviewed_at: null,
    review_note: null,
    credential_id: null,
    original_deleted_at: null,
    encryption_key_version: null,
    retention_rule: null,
    retain_until: null,
    intended_credential_type: input.intended_credential_type ?? null,
    returned_to_review_at: null,
  };
}

/**
 * receiveUpload — steps 1 to 4: check, scan, clean and store one upload.
 *
 * Takes: the dependencies and the upload. Returns: the document row. Its
 * status says what happened: rejected_file, rejected_malware, scan_failed,
 * or awaiting_extraction (stored and ready for the worker).
 */
export async function receiveUpload(deps: UploadDeps, input: UploadInput): Promise<DocumentRecord> {
  const now = deps.now?.() ?? new Date();
  const base = baseRecord(input);

  // Step 1: cheap checks first.
  const check = checkFile(input.bytes, input.claimed_type, deps.limits ?? DEFAULT_FILE_LIMITS);
  if (!check.ok) {
    return deps.repo.insertDocument({ ...base, status: 'rejected_file', rejection_reason: check.reason });
  }
  const typed = { ...base, media_type: check.mediaType };

  // Step 2: malware scan. Only a clear "clean" lets the file through.
  const scan = await deps.scanner.scan(input.bytes);
  const scanned = { ...typed, scanned_at: now, scan_engine: scan.engine };
  if (scan.verdict === 'infected') {
    return deps.repo.insertDocument({
      ...scanned,
      status: 'rejected_malware',
      rejection_reason: 'The malware scan flagged this file, so it was not stored.',
    });
  }
  if (scan.verdict === 'error') {
    return deps.repo.insertDocument({
      ...scanned,
      status: 'scan_failed',
      rejection_reason: 'The file could not be scanned right now, so it was not stored. Please try again later.',
    });
  }

  // Step 3: remove hidden metadata. A damaged image is refused, not half-cleaned.
  let clean: Uint8Array;
  try {
    clean = stripMetadata(input.bytes, check.mediaType);
  } catch {
    return deps.repo.insertDocument({ ...scanned, status: 'rejected_file', rejection_reason: 'The image file is damaged.' });
  }

  // Step 4: encrypt, store privately, then record the row. Paths use ids
  // only, no names. The fingerprint is of the clean original, so it proves
  // what was reviewed whatever key it is stored under.
  const id = randomUUID();
  const storage_path = `${input.company_id}/${input.subject_id}/${id}`;
  const encrypted = encryptDocument(clean, { company_id: input.company_id, document_id: id }, deps.keys);
  await deps.store.put(storage_path, encrypted, check.mediaType);
  try {
    return await deps.repo.insertDocument({
      ...scanned,
      id,
      status: 'awaiting_extraction',
      size_bytes: clean.length,
      sha256: createHash('sha256').update(clean).digest('hex'),
      storage_path,
      encryption_key_version: deps.keys.currentVersion,
    });
  } catch (err) {
    // If the row could not be saved, do not leave an orphan file behind.
    await deps.store.delete(storage_path).catch(() => undefined);
    throw err;
  }
}

/** What the extraction step needs from outside. */
export interface ExtractDeps {
  repo: DocumentRepository;
  store: DocumentStore;
  reader: DateReader;
  keys: KeyProvider;
}

/**
 * extractDates — step 5: hands the stored file to the AI worker and saves
 * what it read, then marks the upload as waiting for review.
 *
 * Takes: the dependencies, the document id, and the credential types the
 * worker may choose from (candidatesFor in src/extraction/candidates.ts).
 * Returns: the saved extraction. Whatever the worker says, even if it
 * fails, the upload moves to awaiting_review, because a person can always
 * type the dates by hand.
 */
export async function extractDates(
  deps: ExtractDeps,
  documentId: string,
  candidates: ExtractionCandidate[],
): Promise<ExtractionRecord> {
  const doc = await deps.repo.getDocument(documentId);
  if (!doc) throw new Error(`Document ${documentId} not found.`);
  if (doc.status !== 'awaiting_extraction' || !doc.storage_path || !doc.media_type) {
    throw new Error(`Document ${documentId} is not waiting for the date reader (status ${doc.status}).`);
  }

  // Decrypt here, in the server step; the worker only ever sees plain bytes
  // of this one file, never a key.
  const bytes = decryptDocument(await deps.store.get(doc.storage_path), { company_id: doc.company_id, document_id: doc.id }, deps.keys);
  // The worker gets the file, the candidate list and, for the "first
  // check", which candidate the uploader said it is. Nothing else. An
  // intended type that is not in the list (e.g. the pack changed since)
  // is simply not passed on.
  const expected = candidates.some((c) => c.credential_type === doc.intended_credential_type) ? doc.intended_credential_type : null;
  const result = await deps.reader.read({ bytes, mediaType: doc.media_type, candidates, expected });

  const extraction = await deps.repo.insertExtraction({
    company_id: doc.company_id,
    document_id: doc.id,
    outcome: result.outcome,
    model: result.model,
    fields: result.outcome === 'read' ? result.fields : null,
    message: result.outcome === 'read' ? null : result.message,
  });
  await deps.repo.updateDocument(doc.id, { status: 'awaiting_review' });
  return extraction;
}

/**
 * processUpload — the whole pipeline for one upload: receive, then read
 * dates if the file was accepted.
 *
 * Takes: both sets of dependencies, the upload and the candidate list.
 * Returns: the final document row and the extraction (null when the file
 * was refused before storage).
 */
export async function processUpload(
  deps: UploadDeps & ExtractDeps,
  input: UploadInput,
  candidates: ExtractionCandidate[],
): Promise<{ document: DocumentRecord; extraction: ExtractionRecord | null }> {
  const received = await receiveUpload(deps, input);
  if (received.status !== 'awaiting_extraction') return { document: received, extraction: null };
  const extraction = await extractDates(deps, received.id, candidates);
  const document = (await deps.repo.getDocument(received.id))!;
  return { document, extraction };
}
