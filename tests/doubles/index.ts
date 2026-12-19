/**
 * doubles/index.ts — stand-ins ("test doubles") for everything outside our
 * code: storage, the database, ClamAV, Claude, Resend and Twilio.
 *
 * WHY
 *   Tests must never touch a live account, send a real message, or spend
 *   money on an API call (and must give the same answer every time). Each
 *   double here does the minimum its real counterpart does, in memory, and
 *   remembers what it was asked so a test can check it.
 */
import { randomUUID } from 'node:crypto';
import type {
  AccessLog,
  AccessLogEntry,
  DocumentRecord,
  DocumentRepository,
  DocumentStore,
  ExtractionRecord,
  NewCredential,
} from '../../src/documents/ports.js';
import type { MalwareScanner, ScanResult } from '../../src/documents/scanner.js';
import { MasterKeyProvider } from '../../src/documents/encryption.js';
import type { DateReader, ReadOutcome, ReadRequest } from '../../src/extraction/claude-reader.js';
import type { DeliveryRecord, ReminderBatch, ReminderRepository, ReserveResult } from '../../src/reminders/run.js';
import { reminderKey } from '../../src/reminders/plan.js';
import type { EmailSender, OutgoingEmail, OutgoingSms, SmsSender } from '../../src/reminders/senders.js';
import { SendError } from '../../src/reminders/senders.js';

/** Private storage, as a Map from path to bytes. */
export class InMemoryDocumentStore implements DocumentStore {
  readonly files = new Map<string, Uint8Array>();
  async put(path: string, bytes: Uint8Array): Promise<void> {
    this.files.set(path, bytes);
  }
  async get(path: string): Promise<Uint8Array> {
    const f = this.files.get(path);
    if (!f) throw new Error(`no file at ${path}`);
    return f;
  }
  async delete(path: string): Promise<void> {
    this.files.delete(path);
  }
}

/** The database tables the document pipeline uses, as arrays. */
export class InMemoryDocumentRepository implements DocumentRepository {
  readonly documents: DocumentRecord[] = [];
  readonly extractions: ExtractionRecord[] = [];
  readonly credentials: (NewCredential & { id: string })[] = [];

  async insertDocument(doc: Omit<DocumentRecord, 'id' | 'created_at'> & { id?: string; created_at?: Date }): Promise<DocumentRecord> {
    const row: DocumentRecord = { ...doc, id: doc.id ?? randomUUID(), created_at: doc.created_at ?? new Date() };
    this.documents.push(row);
    return { ...row };
  }
  async updateDocument(id: string, patch: Partial<DocumentRecord>): Promise<DocumentRecord> {
    const row = this.documents.find((d) => d.id === id);
    if (!row) throw new Error(`no document ${id}`);
    Object.assign(row, patch);
    return { ...row };
  }
  async getDocument(id: string): Promise<DocumentRecord | null> {
    const row = this.documents.find((d) => d.id === id);
    return row ? { ...row } : null;
  }
  async insertExtraction(e: Omit<ExtractionRecord, 'id' | 'created_at'>): Promise<ExtractionRecord> {
    const row = { ...e, id: randomUUID(), created_at: new Date() };
    this.extractions.push(row);
    return row;
  }
  async latestExtraction(documentId: string): Promise<ExtractionRecord | null> {
    return this.extractions.filter((e) => e.document_id === documentId).at(-1) ?? null;
  }
  async insertCredential(c: NewCredential): Promise<{ id: string }> {
    const id = randomUUID();
    this.credentials.push({ ...c, id });
    return { id };
  }
  async listDocuments(filter: { statuses: DocumentRecord['status'][]; waitingBefore: Date }): Promise<DocumentRecord[]> {
    // "Waiting since" restarts when an approval is undone (see ports.ts).
    return this.documents.filter((d) => filter.statuses.includes(d.status) && (d.returned_to_review_at ?? d.created_at) < filter.waitingBefore);
  }
  async rejectCredential(credentialId: string): Promise<void> {
    const row = this.credentials.find((c) => c.id === credentialId);
    // The in-memory row is typed "verified"; widen it to record the change.
    if (row) (row as { review_status: string }).review_status = 'rejected';
  }
  async listKeptOriginals(): Promise<DocumentRecord[]> {
    return this.documents.filter((d) => d.status === 'verified' && d.storage_path !== null).map((d) => ({ ...d }));
  }
  /** Events recorded for subjects: "subjectId|eventType" -> date. Tests fill this in. */
  readonly events = new Map<string, string>();
  async subjectEventDate(subjectId: string, eventType: string): Promise<string | null> {
    return this.events.get(`${subjectId}|${eventType}`) ?? null;
  }
}

/** The access log, as an array. */
export class InMemoryAccessLog implements AccessLog {
  readonly entries: AccessLogEntry[] = [];
  async record(entry: AccessLogEntry): Promise<void> {
    this.entries.push(entry);
  }
}

/** A test key provider: fixed master keys, so tests never need a real secret. */
export function testKeys(versions: number[] = [1]): MasterKeyProvider {
  return new MasterKeyProvider(new Map(versions.map((v) => [v, Buffer.alloc(32, v)])));
}

/** A scanner that gives a fixed answer and counts how often it was asked. */
export class FakeScanner implements MalwareScanner {
  calls = 0;
  constructor(private readonly result: ScanResult = { verdict: 'clean', engine: 'fake-clamav' }) {}
  async scan(): Promise<ScanResult> {
    this.calls += 1;
    return this.result;
  }
}

/** A date reader that returns a fixed outcome and remembers what it saw. */
export class FakeDateReader implements DateReader {
  readonly requests: ReadRequest[] = [];
  constructor(private readonly outcome: ReadOutcome) {}
  async read(request: ReadRequest): Promise<ReadOutcome> {
    this.requests.push(request);
    return this.outcome;
  }
}

/** Records emails instead of sending them. Can be told to fail. */
export class RecordingEmailSender implements EmailSender {
  readonly sent: OutgoingEmail[] = [];
  failNext = 0;
  async send(email: OutgoingEmail): Promise<{ id: string }> {
    if (this.failNext > 0) {
      this.failNext -= 1;
      throw new SendError('resend', 503);
    }
    this.sent.push(email);
    return { id: `email-${this.sent.length}` };
  }
}

/** Records texts instead of sending them. */
export class RecordingSmsSender implements SmsSender {
  readonly sent: OutgoingSms[] = [];
  async send(sms: OutgoingSms): Promise<{ id: string }> {
    this.sent.push(sms);
    return { id: `SM${this.sent.length}` };
  }
}

/** The reminder tables, in memory. */
export class InMemoryReminderRepository implements ReminderRepository {
  readonly deliveries: DeliveryRecord[] = [];
  constructor(public batches: ReminderBatch[]) {}
  async listBatches(): Promise<ReminderBatch[]> {
    return this.batches;
  }
  async sentKeys(subjectId: string): Promise<Set<string>> {
    return new Set(
      this.deliveries
        .filter((d) => d.subject_id === subjectId && d.status === 'sent')
        .map((d) => reminderKey(d.contact_id, d.subject_id, d.requirement_id, d.lapse_on, d.days_before)),
    );
  }
  async recordDelivery(d: DeliveryRecord): Promise<void> {
    this.deliveries.push(d);
  }

  /**
   * A tiny stand-in for the database's daily caps (reserve_email_send):
   * at most `perAddressPerDay` emails to one address, and none to an
   * address in `stopped`. The real rules are tested against the real
   * database in tests/db/reminder-contacts.test.ts.
   */
  perAddressPerDay = 4;
  readonly stopped = new Set<string>();
  readonly reservations: { companyId: string; address: string }[] = [];
  async reserveSend(companyId: string, address: string): Promise<ReserveResult> {
    if (this.stopped.has(address)) return 'stopped';
    if (this.reservations.filter((r) => r.address === address).length >= this.perAddressPerDay) return 'address_limit';
    this.reservations.push({ companyId, address });
    return 'ok';
  }
}

/** One request a fake fetch received. */
export interface CapturedRequest {
  url: string;
  init: RequestInit;
}

/**
 * fakeFetch — a stand-in for the global fetch. Records each request and
 * answers with the given status and JSON body. No network is used.
 */
export function fakeFetch(status: number, body: unknown): { fetch: typeof fetch; requests: CapturedRequest[] } {
  const requests: CapturedRequest[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    requests.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { fetch: fn, requests };
}

/** Tiny valid-looking files for tests. */
export const SAMPLE = {
  /** A minimal PDF: the signature plus a little body. */
  pdf: (extra = ''): Uint8Array => Buffer.from(`%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n${extra}\n%%EOF\n`, 'latin1'),
  /** Bytes that are not any accepted type. */
  exe: (): Uint8Array => Buffer.from('MZ\x90\x00 not a document', 'latin1'),
};
