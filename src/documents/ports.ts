/**
 * ports.ts — the shapes of the document pipeline's records, and the small
 * interfaces ("ports") it uses to reach storage and the database.
 *
 * WHY PORTS
 *   The pipeline code says WHAT happens to an upload, in order. HOW a file
 *   is stored (Supabase Storage) or a row is saved (Supabase Postgres) is
 *   plugged in from outside. That way:
 *     - the tests run the whole pipeline with in-memory stand-ins
 *       (tests/doubles/), touching no live account;
 *     - the Supabase versions can be written and swapped in later without
 *       changing the pipeline's rules.
 *   The records mirror the tables in
 *   supabase/migrations/20261216000000_documents_and_reminders.sql.
 */
import type { AllowedMediaType } from './file-checks.js';
import type { ExtractedFields } from '../extraction/output-schema.js';
import type { DocumentRetention } from '../engine/index.js';

/** Where an upload is in the pipeline. Same list as documents.status. */
export type DocumentStatus =
  | 'rejected_file'
  | 'rejected_malware'
  | 'scan_failed'
  | 'awaiting_extraction'
  | 'awaiting_review'
  | 'verified'
  | 'rejected'
  | 'expired_unreviewed';

/** One row of the documents table. */
export interface DocumentRecord {
  id: string;
  company_id: string;
  subject_id: string;
  uploaded_by: string | null;
  status: DocumentStatus;
  rejection_reason: string | null;
  /** The real type from the file's bytes. null only for refused files. */
  media_type: AllowedMediaType | null;
  size_bytes: number;
  sha256: string | null;
  storage_path: string | null;
  scanned_at: Date | null;
  scan_engine: string | null;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  review_note: string | null;
  credential_id: string | null;
  original_deleted_at: Date | null;
  /** Which master key version encrypted the stored file (encryption.ts). */
  encryption_key_version: number | null;
  /** The rule pack's retention rule, copied at approval (see engine retention.ts). */
  retention_rule: DocumentRetention | null;
  /** Last day to keep the original. null while waiting for an event (e.g. employment end). */
  retain_until: string | null;
  /**
   * What the uploader said this is for (a pack credential type), or null.
   * Only a hint for the AI first check and the reviewer.
   */
  intended_credential_type: string | null;
  /** When a reviewer last undid the approval and sent it back to the queue. */
  returned_to_review_at: Date | null;
  created_at: Date;
}

/** One row of the document_extractions table. */
export interface ExtractionRecord {
  id: string;
  company_id: string;
  document_id: string;
  outcome: 'read' | 'unreadable' | 'refused' | 'failed';
  model: string;
  /** Present when outcome is "read". */
  fields: ExtractedFields | null;
  /** The worker's message for the other outcomes. */
  message: string | null;
  created_at: Date;
}

/** A new credential row, created only when a person approves an upload. */
export interface NewCredential {
  company_id: string;
  subject_id: string;
  credential_type: string;
  issuer_name: string | null;
  issued_on: string | null;
  expires_on: string | null;
  issuer_time_zone: string;
  source_id: string;
  verification_level: number;
  review_status: 'verified';
  created_by: string;
}

/** Private file storage (Supabase Storage bucket "documents" in production). */
export interface DocumentStore {
  put(path: string, bytes: Uint8Array, mediaType: AllowedMediaType): Promise<void>;
  get(path: string): Promise<Uint8Array>;
  delete(path: string): Promise<void>;
}

/** The database calls the pipeline needs. */
export interface DocumentRepository {
  insertDocument(doc: Omit<DocumentRecord, 'id' | 'created_at'> & { id?: string; created_at?: Date }): Promise<DocumentRecord>;
  updateDocument(id: string, patch: Partial<Omit<DocumentRecord, 'id' | 'company_id'>>): Promise<DocumentRecord>;
  getDocument(id: string): Promise<DocumentRecord | null>;
  insertExtraction(e: Omit<ExtractionRecord, 'id' | 'created_at'>): Promise<ExtractionRecord>;
  latestExtraction(documentId: string): Promise<ExtractionRecord | null>;
  insertCredential(c: NewCredential): Promise<{ id: string }>;
  /**
   * Documents in one of the statuses that have been waiting since before
   * the given moment. "Waiting since" is returned_to_review_at when an
   * approval was undone, otherwise created_at.
   */
  listDocuments(filter: { statuses: DocumentStatus[]; waitingBefore: Date }): Promise<DocumentRecord[]>;
  /**
   * Marks a credential "rejected" so it no longer counts. Used when an
   * approval is undone or changed. The database's review guard does the
   * same on its own; doing it here too keeps the in-memory tests honest.
   */
  rejectCredential(credentialId: string): Promise<void>;
  /** Verified documents whose original file is still stored. */
  listKeptOriginals(): Promise<DocumentRecord[]>;
  /** The date an event (e.g. employment_end) happened to a subject, if recorded. */
  subjectEventDate(subjectId: string, eventType: string): Promise<string | null>;
}

/** One row of document_access_log: who opened which document, and how. */
export interface AccessLogEntry {
  company_id: string;
  document_id: string;
  user_id: string;
  action: 'view' | 'print' | 'download';
  accessed_at: Date;
}

/** Records every view, print and download (security baseline, "Logging"). */
export interface AccessLog {
  record(entry: AccessLogEntry): Promise<void>;
}
