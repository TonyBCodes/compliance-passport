/**
 * pipeline-and-review.test.ts — an upload's whole journey, with stand-ins
 * for storage, the database, ClamAV and Claude (tests/doubles).
 *
 * The rules these tests protect:
 *   - a refused or infected file is never stored
 *   - photos lose their metadata before storage AND before the AI sees them
 *   - the AI's answer is only a suggestion: no credential until a person
 *     approves, and the engine shows nothing as met before that
 *   - a rejected or unreviewed upload's file is deleted
 *   - an approved original is kept (encrypted) only when the rule pack says
 *     the records must be kept, never for ID documents or when the reviewer
 *     says an ID/account number is visible, and is deleted when the
 *     retention period ends
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { processUpload, receiveUpload } from '../../src/documents/pipeline.js';
import { approveUpload, purgeExpiredOriginals, purgeUnreviewed, rejectUpload, ReviewError } from '../../src/documents/review.js';
import { decryptDocument } from '../../src/documents/encryption.js';
import { evaluate, type LoadedPack } from '../../src/engine/index.js';
import { candidatesFor } from '../../src/extraction/candidates.js';
import type { ReadOutcome } from '../../src/extraction/claude-reader.js';
import { FakeDateReader, FakeScanner, InMemoryDocumentRepository, InMemoryDocumentStore, SAMPLE, testKeys } from '../doubles/index.js';
import { miAfc, resultFor } from '../helpers.js';
import { contains, makeJpeg } from './images.js';

const REVIEWER = 'user-reviewer';
let pack: LoadedPack;
beforeAll(async () => {
  pack = await miAfc();
});

/** A good answer from the (pretend) AI worker for a CPR card. */
const GOOD_READ: ReadOutcome = {
  outcome: 'read',
  model: 'claude-opus-5-5',
  fields: {
    credential_type: 'mi-afc.dcs.cpr',
    issuer_name: 'Example CPR Training Co.',
    issued_on: '2026-11-02',
    expires_on: '2028-11-30',
    confidence: 'high',
    instructions_detected: false,
    sensitive_numbers_visible: false,
    matches_expected: null,
    notes: null,
  },
};

/** A fresh set of stand-ins. */
function setup(reader: ReadOutcome = GOOD_READ, scanner = new FakeScanner()) {
  return {
    repo: new InMemoryDocumentRepository(),
    store: new InMemoryDocumentStore(),
    scanner,
    reader: new FakeDateReader(reader),
    keys: testKeys(),
  };
}

const upload = (bytes: Uint8Array, claimed: string | null) => ({
  company_id: 'company-1',
  subject_id: 'person-1',
  uploaded_by: 'user-uploader',
  claimed_type: claimed,
  bytes,
});

describe('the upload pipeline', () => {
  it('a clean upload is stored, read, and left waiting for a person', async () => {
    const deps = setup();
    const { document, extraction } = await processUpload(deps, upload(SAMPLE.pdf(), 'application/pdf'), candidatesFor(pack, 'person'));
    expect(document.status).toBe('awaiting_review');
    expect(document.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(deps.store.files.has(document.storage_path!)).toBe(true);
    expect(extraction).toMatchObject({ outcome: 'read', fields: { expires_on: '2028-11-30' } });
    // The AI's answer created NO credential.
    expect(deps.repo.credentials).toHaveLength(0);
  });

  it('the worker is given only the file and the pack-derived choices', async () => {
    const deps = setup();
    await processUpload(deps, upload(SAMPLE.pdf(), 'application/pdf'), candidatesFor(pack, 'person'));
    const request = deps.reader.requests[0]!;
    // "expected" is the uploader's pick, and only ever one of the candidates
    // (tests/documents/undo-and-first-check.test.ts); null here.
    expect(Object.keys(request).sort()).toEqual(['bytes', 'candidates', 'expected', 'mediaType']);
    expect(request.expected).toBeNull();
    expect(request.candidates.map((c) => c.credential_type)).toContain('mi-afc.dcs.cpr');
  });

  it('strips photo metadata before storing and before the AI sees it', async () => {
    const deps = setup();
    const { document } = await processUpload(deps, upload(makeJpeg(true), 'image/jpeg'), candidatesFor(pack, 'person'));
    expect(contains(deps.store.files.get(document.storage_path!)!, 'GPS')).toBe(false);
    expect(contains(deps.reader.requests[0]!.bytes, 'GPS')).toBe(false);
  });

  it('refuses a wrong file type without scanning or storing it', async () => {
    const deps = setup();
    const doc = await receiveUpload(deps, upload(SAMPLE.exe(), 'application/pdf'));
    expect(doc).toMatchObject({ status: 'rejected_file', storage_path: null, media_type: null });
    expect(deps.scanner.calls).toBe(0);
    expect(deps.store.files.size).toBe(0);
  });

  it('never stores an infected file', async () => {
    const deps = setup(GOOD_READ, new FakeScanner({ verdict: 'infected', engine: 'fake', signature: 'Eicar' }));
    const { document, extraction } = await processUpload(deps, upload(SAMPLE.pdf(), null), candidatesFor(pack, 'person'));
    expect(document.status).toBe('rejected_malware');
    expect(extraction).toBeNull();
    expect(deps.store.files.size).toBe(0);
    expect(deps.reader.requests).toHaveLength(0);
  });

  it('fails closed when the scanner cannot answer', async () => {
    const deps = setup(GOOD_READ, new FakeScanner({ verdict: 'error', engine: 'fake', message: 'down' }));
    const { document } = await processUpload(deps, upload(SAMPLE.pdf(), null), candidatesFor(pack, 'person'));
    expect(document.status).toBe('scan_failed');
    expect(deps.store.files.size).toBe(0);
  });

  it('still reaches a person when the AI cannot read the document', async () => {
    const deps = setup({ outcome: 'failed', model: 'claude-opus-5-5', message: 'could not be reached' });
    const { document, extraction } = await processUpload(deps, upload(SAMPLE.pdf(), null), candidatesFor(pack, 'person'));
    expect(document.status).toBe('awaiting_review');
    expect(extraction).toMatchObject({ outcome: 'failed', fields: null });
  });
});

describe('the human review', () => {
  /** Runs an upload through to awaiting_review and returns the stand-ins and the document. */
  async function pending(reader: ReadOutcome = GOOD_READ) {
    const deps = setup(reader);
    const { document } = await processUpload(deps, upload(SAMPLE.pdf(), null), candidatesFor(pack, 'person'));
    return { deps, document };
  }

  const values = {
    credential_type: 'mi-afc.dcs.cpr',
    issuer_name: 'Example CPR Training Co.',
    issued_on: '2026-11-02',
    expires_on: '2028-11-30',
    issuer_time_zone: 'America/Detroit',
    source_id: 'uploaded_certificate',
  };

  it('approving creates a verified credential (level 3) and keeps the original, encrypted', async () => {
    const { deps, document } = await pending();
    const result = await approveUpload(deps, {
      documentId: document.id, reviewerUserId: REVIEWER, pack, subjectKind: 'person', values, sensitiveNumbersVisible: false,
    });
    expect(result.corrected_fields).toEqual([]);
    expect(deps.repo.credentials[0]).toMatchObject({
      credential_type: 'mi-afc.dcs.cpr',
      expires_on: '2028-11-30',
      review_status: 'verified',
      verification_level: 3,
      created_by: REVIEWER,
    });
    // MI AFC staff records: kept until 2 years after employment ends
    // (R 400.639(2)). The person still works here, so no end date yet.
    expect(result).toMatchObject({ original_kept: true, retain_until: null });
    const after = (await deps.repo.getDocument(document.id))!;
    expect(after).toMatchObject({ status: 'verified', reviewed_by: REVIEWER, credential_id: result.credential_id, encryption_key_version: 1 });
    expect(after.retention_rule).toMatchObject({ keep: true, counted_from: { event: 'employment_end' } });
    expect(after.original_deleted_at).toBeNull();

    // What sits in storage is ciphertext: the PDF header is nowhere in it,
    // and only the right company + document can open it.
    const stored = deps.store.files.get(after.storage_path!)!;
    expect(contains(stored, '%PDF')).toBe(false);
    const opened = decryptDocument(stored, { company_id: 'company-1', document_id: document.id }, deps.keys);
    expect(new TextDecoder().decode(opened.subarray(0, 4))).toBe('%PDF');
    expect(() => decryptDocument(stored, { company_id: 'company-2', document_id: document.id }, deps.keys)).toThrow();
  });

  it('never keeps the original when the reviewer says an ID or account number is visible', async () => {
    const { deps, document } = await pending();
    const result = await approveUpload(deps, {
      documentId: document.id, reviewerUserId: REVIEWER, pack, subjectKind: 'person', values, sensitiveNumbersVisible: true,
    });
    expect(result.original_kept).toBe(false);
    expect(await deps.repo.getDocument(document.id)).toMatchObject({ status: 'verified', storage_path: null });
    expect(deps.store.files.size).toBe(0);
  });

  it("never keeps a driver's license image (the rule pack says keep: false)", async () => {
    const { deps, document } = await pending();
    const result = await approveUpload(deps, {
      documentId: document.id,
      reviewerUserId: REVIEWER,
      pack,
      subjectKind: 'person',
      values: { ...values, credential_type: 'mi-afc.driver.license', issuer_name: 'Michigan Secretary of State', issued_on: '2024-03-01', expires_on: '2028-03-01' },
      sensitiveNumbersVisible: false,
    });
    expect(result.original_kept).toBe(false);
    expect(deps.store.files.size).toBe(0);
  });

  it('deletes a kept original once the retention period is over', async () => {
    const { deps, document } = await pending();
    await approveUpload(deps, { documentId: document.id, reviewerUserId: REVIEWER, pack, subjectKind: 'person', values, sensitiveNumbersVisible: false });

    // Still employed: nothing to delete.
    expect(await purgeExpiredOriginals(deps)).toBe(0);
    expect(deps.store.files.size).toBe(1);

    // Employment ends Jun 30, 2026 -> keep through Jun 30, 2028.
    deps.repo.events.set('person-1|employment_end', '2026-06-30');
    const onLastDay = { ...deps, now: () => new Date('2028-06-30T16:00:00Z') };
    expect(await purgeExpiredOriginals(onLastDay)).toBe(0);
    expect((await deps.repo.getDocument(document.id))!.retain_until).toBe('2028-06-30');
    expect(deps.store.files.size).toBe(1);

    const dayAfter = { ...deps, now: () => new Date('2028-07-01T16:00:00Z') };
    expect(await purgeExpiredOriginals(dayAfter)).toBe(1);
    expect(await deps.repo.getDocument(document.id)).toMatchObject({ storage_path: null });
    expect(deps.store.files.size).toBe(0);
  });

  it('records which suggested values the person corrected', async () => {
    const { deps, document } = await pending();
    const result = await approveUpload(deps, {
      documentId: document.id,
      reviewerUserId: REVIEWER,
      pack,
      subjectKind: 'person',
      values: { ...values, expires_on: '2028-10-31' },
      sensitiveNumbersVisible: false,
    });
    expect(result.corrected_fields).toEqual(['expires_on']);
  });

  it('the engine counts the CPR card only after a person approves it', async () => {
    const { deps, document } = await pending();
    const facts = {
      subject: { id: 'person-1', kind: 'person', attributes: { roles: ['direct_care_staff'] } },
      events: [{ event_type: 'start_independent_work', occurred_on: '2026-11-01' }],
      as_of: '2026-12-15',
    };
    // Before review: the upload is not a credential, so CPR is missing.
    expect(resultFor(evaluate(pack, { ...facts, credentials: [] }), 'mi-afc.dcs.cpr').status).toBe('missing');

    await approveUpload(deps, { documentId: document.id, reviewerUserId: REVIEWER, pack, subjectKind: 'person', values, sensitiveNumbersVisible: false });
    const credentials = deps.repo.credentials.map((c) => ({ ...c, replaced_by: null }));
    expect(resultFor(evaluate(pack, { ...facts, credentials }), 'mi-afc.dcs.cpr').status).toBe('met');
  });

  it('refuses values the rule pack does not allow', async () => {
    const { deps, document } = await pending();
    const approve = (v: Partial<typeof values>) =>
      approveUpload(deps, { documentId: document.id, reviewerUserId: REVIEWER, pack, subjectKind: 'person', values: { ...values, ...v }, sensitiveNumbersVisible: false });
    await expect(approve({ credential_type: 'made.up.type' })).rejects.toThrow(/not a credential type/);
    await expect(approve({ source_id: 'nowhere' })).rejects.toThrow(/not an evidence source/);
    await expect(approve({ source_id: 'staff_file' })).rejects.toThrow(/No requirement accepts/);
    await expect(approve({ expires_on: '2028-02-30' })).rejects.toThrow(/real date/);
    await expect(approve({ expires_on: '2025-01-01' })).rejects.toThrow(/before the issue date/);
    await expect(approve({ issuer_time_zone: 'Mars/Base' })).rejects.toThrow(/time zone/);
    expect(deps.repo.credentials).toHaveLength(0);
  });

  it('needs a person, and only decides an upload once', async () => {
    const { deps, document } = await pending();
    const args = { documentId: document.id, pack, subjectKind: 'person', values, sensitiveNumbersVisible: false };
    await expect(approveUpload(deps, { ...args, reviewerUserId: '' })).rejects.toThrow(ReviewError);
    await rejectUpload(deps, { documentId: document.id, reviewerUserId: REVIEWER, reason: 'Wrong person on the card.' });
    await expect(approveUpload(deps, { ...args, reviewerUserId: REVIEWER })).rejects.toThrow(/Only an upload awaiting review/);
  });

  it('rejecting deletes the original and creates nothing', async () => {
    const { deps, document } = await pending();
    await rejectUpload(deps, { documentId: document.id, reviewerUserId: REVIEWER, reason: 'Blurry.' });
    expect(await deps.repo.getDocument(document.id)).toMatchObject({ status: 'rejected', rejection_reason: 'Blurry.', storage_path: null });
    expect(deps.store.files.size).toBe(0);
    expect(deps.repo.credentials).toHaveLength(0);
  });

  it('purges uploads nobody reviewed within 30 days', async () => {
    const { deps, document } = await pending();
    // Pretend the upload arrived 31 days ago.
    await deps.repo.updateDocument(document.id, { created_at: new Date(Date.now() - 31 * 86_400_000) });
    expect(await purgeUnreviewed(deps)).toBe(1);
    expect(await deps.repo.getDocument(document.id)).toMatchObject({ status: 'expired_unreviewed', storage_path: null });
    expect(deps.store.files.size).toBe(0);
  });
});
