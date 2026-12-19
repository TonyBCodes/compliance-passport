/**
 * documents.ts — plugs the phase 2 document pipeline (../src/documents)
 * into the live services: Supabase Storage for files, Supabase Postgres for
 * rows, ClamAV for virus scans, and the Claude date reader.
 *
 * WHY THIS FILE EXISTS
 *   The pipeline was written against small interfaces ("ports", see
 *   src/documents/ports.ts) so it could be tested without live accounts.
 *   This file provides the real versions of those ports.
 *
 * TWO DATABASE CONNECTIONS, ON PURPOSE
 *   - The SERVER connection uses the secret (service role) key, which skips
 *     row-level security. Only the server may store files, create document
 *     rows, save what the AI read, and delete originals.
 *   - The PERSON connection is the signed-in reviewer's own. Approving or
 *     rejecting an upload, and creating the credential, go through it, so
 *     the database's review guard (app.guard_document_review) sees who is
 *     deciding and refuses the server. Even a bug here cannot approve an
 *     upload without a signed-in person.
 *
 * SWITCHED OFF UNTIL SET UP
 *   Uploads need these environment settings (never in code, house rule 6):
 *     SUPABASE_SECRET_KEY    server key for storage and document rows
 *     DOCUMENT_MASTER_KEYS   "1:<base64 32 bytes>", encrypts every file
 *     DOCUMENT_LINK_SECRET   signs the 5-minute view/print links
 *     CLAMD_HOST, CLAMD_PORT the virus scanner (uploads fail closed without it)
 *     CLAMD_TLS_CA, CLAMD_TLS_CERT, CLAMD_TLS_KEY
 *                            the certificates that encrypt and lock the
 *                            connection to the scanner (required whenever
 *                            the scanner is on another machine; see
 *                            src/documents/scanner.ts and scanner/README.md)
 *     ANTHROPIC_API_KEY      optional: the date reader. Without it, uploads
 *                            still go to review and a person types the dates.
 *   documentSetup() reports which are missing, so pages can say
 *   "uploads are not switched on yet" instead of failing.
 */
import 'server-only';
import { createClient as createSupabaseClient, type SupabaseClient } from '@supabase/supabase-js';
import { keyProviderFromEnv, type KeyProvider } from '@engine-src/documents/encryption';
import { clamdScannerFromEnv, missingScannerSettings, type MalwareScanner } from '@engine-src/documents/scanner';
import type {
  AccessLog,
  DocumentRecord,
  DocumentRepository,
  DocumentStatus,
  DocumentStore,
  ExtractionRecord,
  NewCredential,
} from '@engine-src/documents/ports';
import type { AccessChecker } from '@engine-src/documents/access';
import type { AllowedMediaType } from '@engine-src/documents/file-checks';
import { claudeDateReaderFromEnv, type DateReader } from '@engine-src/extraction/claude-reader';
import { getSupabaseEnv } from '@/lib/supabase/config';

/** The private storage bucket made by 20261218000000_dashboard_invites_and_self_view.sql. */
export const DOCUMENTS_BUCKET = 'documents';

/** What is set up, and what is missing (names only, never values). */
export interface DocumentSetup {
  ready: boolean;
  missing: string[];
  /** True when the AI date reader is switched on. */
  dateReader: boolean;
}

/**
 * documentSetup — takes nothing, returns which upload settings are present.
 * Never reads out a secret's value.
 */
export function documentSetup(env: NodeJS.ProcessEnv = process.env): DocumentSetup {
  const missing: string[] = [];
  if (!getSupabaseEnv()) missing.push('NEXT_PUBLIC_SUPABASE_URL');
  if (!secretKey(env)) missing.push('SUPABASE_SECRET_KEY');
  if (!env.DOCUMENT_MASTER_KEYS) missing.push('DOCUMENT_MASTER_KEYS');
  if (!env.DOCUMENT_LINK_SECRET) missing.push('DOCUMENT_LINK_SECRET');
  // CLAMD_HOST, plus the certificate settings when the scanner is remote.
  missing.push(...missingScannerSettings(env));
  return { ready: missing.length === 0, missing, dateReader: Boolean(env.ANTHROPIC_API_KEY) };
}

/** The server key. Supabase's newer name first, the older one as a fallback. */
function secretKey(env: NodeJS.ProcessEnv): string | undefined {
  return env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY || undefined;
}

/**
 * serverClient — takes nothing, returns a Supabase connection with the
 * server key (skips row-level security). Use only after checking the
 * person may do what is being done.
 */
export function serverClient(): SupabaseClient {
  const env = getSupabaseEnv();
  const key = secretKey(process.env);
  if (!env || !key) throw new Error('Uploads are not switched on yet (server key missing).');
  return createSupabaseClient(env.url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** The live services the pipeline needs. */
export interface DocumentServices {
  server: SupabaseClient;
  repo: SupabaseDocumentRepository;
  store: DocumentStore;
  keys: KeyProvider;
  scanner: MalwareScanner;
  reader: DateReader;
  log: AccessLog;
  checker: AccessChecker;
  linkSecret: string;
}

/**
 * documentServices — takes nothing, returns the live services, or throws a
 * plain error naming what is missing (checked with documentSetup first).
 */
export function documentServices(): DocumentServices {
  const setup = documentSetup();
  if (!setup.ready) throw new Error(`Uploads are not switched on yet. Missing settings: ${setup.missing.join(', ')}.`);
  const server = serverClient();
  return {
    server,
    repo: new SupabaseDocumentRepository(server),
    store: new SupabaseDocumentStore(server),
    keys: keyProviderFromEnv(),
    // Builds an encrypted, certificate-checked connection for a remote
    // scanner, and refuses to build a plain one (see scanner.ts).
    scanner: clamdScannerFromEnv(),
    reader: setup.dateReader ? claudeDateReaderFromEnv() : manualDateReader,
    log: new SupabaseAccessLog(server),
    checker: new SupabaseAccessChecker(server),
    linkSecret: process.env.DOCUMENT_LINK_SECRET!,
  };
}

/**
 * manualDateReader — stands in for the AI when ANTHROPIC_API_KEY is not
 * set. It reads nothing; the upload goes straight to review, where a
 * person types the dates. Same outcome as when the AI cannot read a file.
 */
const manualDateReader: DateReader = {
  async read() {
    return { outcome: 'failed', model: 'none', message: 'The automatic date reader is not switched on. Please type the dates.' };
  },
};

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

/** Files in the private "documents" bucket. Files are already encrypted. */
export class SupabaseDocumentStore implements DocumentStore {
  constructor(private readonly server: SupabaseClient) {}

  /** put — saves encrypted bytes. Never overwrites (paths are unique ids). */
  async put(path: string, bytes: Uint8Array, _mediaType: AllowedMediaType): Promise<void> {
    const { error } = await this.server.storage
      .from(DOCUMENTS_BUCKET)
      // Stored as an opaque blob: the real type is in documents.media_type.
      .upload(path, bytes, { contentType: 'application/octet-stream', upsert: false });
    if (error) throw new Error(`Could not store the file: ${error.message}`);
  }

  /** get — reads encrypted bytes back. */
  async get(path: string): Promise<Uint8Array> {
    const { data, error } = await this.server.storage.from(DOCUMENTS_BUCKET).download(path);
    if (error || !data) throw new Error(`Could not read the stored file: ${error?.message ?? 'no data'}`);
    return new Uint8Array(await data.arrayBuffer());
  }

  /** delete — removes a file. */
  async delete(path: string): Promise<void> {
    const { error } = await this.server.storage.from(DOCUMENTS_BUCKET).remove([path]);
    if (error) throw new Error(`Could not delete the stored file: ${error.message}`);
  }
}

// ---------------------------------------------------------------------------
// Database rows
// ---------------------------------------------------------------------------

/** Columns of documents, in the order the pipeline's record lists them. */
const DOCUMENT_COLUMNS =
  'id, company_id, subject_id, uploaded_by, status, rejection_reason, media_type, size_bytes, sha256, storage_path, scanned_at, scan_engine, reviewed_by, reviewed_at, review_note, credential_id, original_deleted_at, encryption_key_version, retention_rule, retain_until, intended_credential_type, returned_to_review_at, created_at';

/** toDate — takes a database timestamp (text) or null, returns a Date or null. */
function toDate(v: unknown): Date | null {
  return typeof v === 'string' ? new Date(v) : null;
}

/** toDocument — takes a documents row from Supabase, returns the pipeline's DocumentRecord. */
function toDocument(row: Record<string, unknown>): DocumentRecord {
  return {
    ...(row as unknown as DocumentRecord),
    scanned_at: toDate(row.scanned_at),
    reviewed_at: toDate(row.reviewed_at),
    original_deleted_at: toDate(row.original_deleted_at),
    returned_to_review_at: toDate(row.returned_to_review_at),
    created_at: toDate(row.created_at) ?? new Date(),
  };
}

/** fromPatch — takes part of a DocumentRecord, returns the same values ready to save (Dates as text). */
function fromPatch(patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) out[k] = v instanceof Date ? v.toISOString() : v;
  return out;
}

/**
 * The pipeline's database calls, made with the SERVER connection. Used for
 * uploads, the AI step and clean-up jobs.
 */
export class SupabaseDocumentRepository implements DocumentRepository {
  constructor(protected readonly server: SupabaseClient) {}

  async insertDocument(doc: Omit<DocumentRecord, 'id' | 'created_at'> & { id?: string; created_at?: Date }): Promise<DocumentRecord> {
    const { data, error } = await this.server.from('documents').insert(fromPatch(doc)).select(DOCUMENT_COLUMNS).single();
    if (error) throw new Error(`Could not save the document: ${error.message}`);
    return toDocument(data);
  }

  async updateDocument(id: string, patch: Partial<Omit<DocumentRecord, 'id' | 'company_id'>>): Promise<DocumentRecord> {
    const { data, error } = await this.server.from('documents').update(fromPatch(patch)).eq('id', id).select(DOCUMENT_COLUMNS).single();
    if (error) throw new Error(`Could not update the document: ${error.message}`);
    return toDocument(data);
  }

  async getDocument(id: string): Promise<DocumentRecord | null> {
    const { data, error } = await this.server.from('documents').select(DOCUMENT_COLUMNS).eq('id', id).maybeSingle();
    if (error) throw new Error(`Could not read the document: ${error.message}`);
    return data ? toDocument(data) : null;
  }

  async insertExtraction(e: Omit<ExtractionRecord, 'id' | 'created_at'>): Promise<ExtractionRecord> {
    // The table stores the AI's fields as columns; a failure's message goes in notes.
    const row = {
      company_id: e.company_id,
      document_id: e.document_id,
      outcome: e.outcome,
      model: e.model,
      credential_type: e.fields?.credential_type ?? null,
      issuer_name: e.fields?.issuer_name ?? null,
      issued_on: e.fields?.issued_on ?? null,
      expires_on: e.fields?.expires_on ?? null,
      confidence: e.fields?.confidence ?? null,
      instructions_detected: e.fields?.instructions_detected ?? false,
      sensitive_numbers_visible: e.fields?.sensitive_numbers_visible ?? false,
      matches_expected: e.fields?.matches_expected ?? null,
      notes: (e.fields ? e.fields.notes : e.message)?.slice(0, 300) ?? null,
    };
    const { data, error } = await this.server.from('document_extractions').insert(row).select('id, created_at').single();
    if (error) throw new Error(`Could not save what the date reader found: ${error.message}`);
    return { ...e, id: data.id as string, created_at: new Date(data.created_at as string) };
  }

  async latestExtraction(documentId: string): Promise<ExtractionRecord | null> {
    const { data, error } = await this.server
      .from('document_extractions')
      .select('*')
      .eq('document_id', documentId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(`Could not read what the date reader found: ${error.message}`);
    return data ? toExtraction(data) : null;
  }

  async insertCredential(c: NewCredential): Promise<{ id: string }> {
    const { data, error } = await this.server.from('credentials').insert(c).select('id').single();
    if (error) throw new Error(`Could not save the credential: ${error.message}`);
    return { id: data.id as string };
  }

  async listDocuments(filter: { statuses: DocumentStatus[]; waitingBefore: Date }): Promise<DocumentRecord[]> {
    // "Waiting since" = returned_to_review_at when an approval was undone,
    // otherwise created_at. Two plain queries are clearer (and safer to
    // write) than one combined "or" filter.
    const before = filter.waitingBefore.toISOString();
    const neverReturned = await this.server
      .from('documents')
      .select(DOCUMENT_COLUMNS)
      .in('status', filter.statuses)
      .is('returned_to_review_at', null)
      .lt('created_at', before);
    if (neverReturned.error) throw new Error(`Could not list documents: ${neverReturned.error.message}`);
    const returned = await this.server
      .from('documents')
      .select(DOCUMENT_COLUMNS)
      .in('status', filter.statuses)
      .lt('returned_to_review_at', before);
    if (returned.error) throw new Error(`Could not list documents: ${returned.error.message}`);
    return [...(neverReturned.data ?? []), ...(returned.data ?? [])].map(toDocument);
  }

  async rejectCredential(credentialId: string): Promise<void> {
    const { error } = await this.server.from('credentials').update({ review_status: 'rejected' }).eq('id', credentialId);
    if (error) throw new Error(`Could not stop the old record counting: ${error.message}`);
  }

  async listKeptOriginals(): Promise<DocumentRecord[]> {
    const { data, error } = await this.server.from('documents').select(DOCUMENT_COLUMNS).eq('status', 'verified').not('storage_path', 'is', null);
    if (error) throw new Error(`Could not list kept originals: ${error.message}`);
    return (data ?? []).map(toDocument);
  }

  async subjectEventDate(subjectId: string, eventType: string): Promise<string | null> {
    const { data, error } = await this.server
      .from('subject_events')
      .select('occurred_on')
      .eq('subject_id', subjectId)
      .eq('event_type', eventType)
      .order('occurred_on', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(`Could not read the event date: ${error.message}`);
    return (data?.occurred_on as string | undefined) ?? null;
  }
}

/** toExtraction — takes a document_extractions row, returns the pipeline's ExtractionRecord. */
export function toExtraction(row: Record<string, unknown>): ExtractionRecord {
  const read = row.outcome === 'read';
  return {
    id: row.id as string,
    company_id: row.company_id as string,
    document_id: row.document_id as string,
    outcome: row.outcome as ExtractionRecord['outcome'],
    model: row.model as string,
    fields: read
      ? {
          credential_type: (row.credential_type as string | null) ?? null,
          issuer_name: (row.issuer_name as string | null) ?? null,
          issued_on: (row.issued_on as string | null) ?? null,
          expires_on: (row.expires_on as string | null) ?? null,
          confidence: (row.confidence as 'high' | 'medium' | 'low' | null) ?? 'low',
          instructions_detected: Boolean(row.instructions_detected),
          sensitive_numbers_visible: Boolean(row.sensitive_numbers_visible),
          matches_expected: (row.matches_expected as 'yes' | 'no' | 'unsure' | null) ?? null,
          notes: (row.notes as string | null) ?? null,
        }
      : null,
    message: read ? null : ((row.notes as string | null) ?? null),
    created_at: new Date(row.created_at as string),
  };
}

/**
 * The columns a signed-in reviewer may change on documents (the same four
 * the database grants, see 20261217000000_tighten_api_grants.sql).
 */
const REVIEWER_COLUMNS = new Set(['status', 'reviewed_by', 'review_note', 'credential_id']);

/**
 * ReviewRepository — the repository used when a person approves or rejects.
 *
 * Splits each write between the two connections (see the top of this file):
 *   - the decision itself (status, reviewed_by, review_note, credential_id)
 *     and the new credential go through the PERSON's connection;
 *   - housekeeping only the server may do (deleting the original, retention
 *     dates, the rejection reason) goes through the SERVER connection.
 * reviewed_at is set by the database trigger, so it is never sent.
 */
export class ReviewRepository extends SupabaseDocumentRepository {
  constructor(
    server: SupabaseClient,
    private readonly person: SupabaseClient,
  ) {
    super(server);
  }

  async insertCredential(c: NewCredential): Promise<{ id: string }> {
    const { data, error } = await this.person.from('credentials').insert(c).select('id').single();
    if (error) throw new Error(`Could not save the credential: ${error.message}`);
    return { id: data.id as string };
  }

  /**
   * rejectCredential — through the PERSON's connection, so row-level
   * security checks they may edit this company's records. (The database's
   * review guard also does this when the upload is undone or changed.)
   */
  async rejectCredential(credentialId: string): Promise<void> {
    const { data, error } = await this.person.from('credentials').update({ review_status: 'rejected' }).eq('id', credentialId).select('id');
    if (error) throw new Error(`Could not stop the old record counting: ${error.message}`);
    if (!data || data.length === 0) throw new Error('You do not have permission to change this record.');
  }

  async updateDocument(id: string, patch: Partial<Omit<DocumentRecord, 'id' | 'company_id'>>): Promise<DocumentRecord> {
    const personPart: Record<string, unknown> = {};
    const serverPart: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fromPatch(patch))) {
      if (k === 'reviewed_at') continue; // the trigger sets it
      (REVIEWER_COLUMNS.has(k) ? personPart : serverPart)[k] = v;
    }
    if (Object.keys(personPart).length > 0) {
      const { data, error } = await this.person.from('documents').update(personPart).eq('id', id).select('id');
      if (error) throw new Error(`Could not record the decision: ${error.message}`);
      // No row back means row-level security refused it (not an owner/admin).
      if (!data || data.length === 0) throw new Error('You do not have permission to review this document.');
    }
    if (Object.keys(serverPart).length > 0) return super.updateDocument(id, serverPart);
    const doc = await this.getDocument(id);
    if (!doc) throw new Error('The document disappeared.');
    return doc;
  }
}

// ---------------------------------------------------------------------------
// Viewing originals
// ---------------------------------------------------------------------------

/** Writes document_access_log rows (server only; append-only in the database). */
export class SupabaseAccessLog implements AccessLog {
  constructor(private readonly server: SupabaseClient) {}

  async record(entry: { company_id: string; document_id: string; user_id: string; action: 'view' | 'print' | 'download'; accessed_at: Date }): Promise<void> {
    const { error } = await this.server.from('document_access_log').insert({ ...entry, accessed_at: entry.accessed_at.toISOString() });
    // No log, no file: the caller stops if this throws.
    if (error) throw new Error(`Could not log the view: ${error.message}`);
  }
}

/**
 * Answers "may this user see this document?" with the same rule as the
 * database's policies: a member of the document's company, or the person
 * the document is about (linked, not archived).
 */
export class SupabaseAccessChecker implements AccessChecker {
  constructor(private readonly server: SupabaseClient) {}

  async userCanSee(userId: string, documentId: string): Promise<boolean> {
    const { data: doc } = await this.server.from('documents').select('company_id, subject_id').eq('id', documentId).maybeSingle();
    if (!doc) return false;
    const { data: member } = await this.server
      .from('company_members')
      .select('user_id')
      .eq('company_id', doc.company_id)
      .eq('user_id', userId)
      .maybeSingle();
    if (member) return true;
    const { data: self } = await this.server
      .from('subjects')
      .select('id')
      .eq('id', doc.subject_id)
      .eq('account_user_id', userId)
      .is('archived_at', null)
      .maybeSingle();
    return Boolean(self);
  }
}
