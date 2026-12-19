/**
 * access.test.ts — checks viewing and printing kept originals
 * (src/documents/access.ts).
 *
 * The rules these tests protect:
 *   - only someone allowed to see the document gets a link
 *   - links last 5 minutes and are checked again when opened
 *   - every view, print or download is logged BEFORE the file is decrypted
 *   - the response tells browsers not to cache or sniff the file
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { ACCESS_LINK_SECONDS, AccessDenied, openDocument, requestDocumentAccess, type AccessChecker } from '../../src/documents/access.js';
import { processUpload } from '../../src/documents/pipeline.js';
import { approveUpload } from '../../src/documents/review.js';
import type { LoadedPack } from '../../src/engine/index.js';
import { candidatesFor } from '../../src/extraction/candidates.js';
import { FakeDateReader, FakeScanner, InMemoryAccessLog, InMemoryDocumentRepository, InMemoryDocumentStore, SAMPLE, testKeys } from '../doubles/index.js';
import { miAfc } from '../helpers.js';

const SECRET = 'document-link-secret-for-tests-only-123';
const NOW = new Date('2026-12-15T15:00:00Z'); // Tue Dec 15, 2026, 10:00 AM ET
let pack: LoadedPack;
beforeAll(async () => {
  pack = await miAfc();
});

/** Lets the test decide who may see what, the way RLS would. */
class FakeChecker implements AccessChecker {
  readonly allowed = new Set<string>();
  async userCanSee(userId: string, documentId: string): Promise<boolean> {
    return this.allowed.has(`${userId}|${documentId}`);
  }
}

/** Uploads and approves a CPR card (kept under the MI AFC staff-record rule). */
async function keptDocument() {
  const repo = new InMemoryDocumentRepository();
  const store = new InMemoryDocumentStore();
  const keys = testKeys();
  const reader = new FakeDateReader({
    outcome: 'read',
    model: 'claude-opus-5-5',
    fields: {
      credential_type: 'mi-afc.dcs.cpr', issuer_name: 'Example CPR Training Co.', issued_on: '2026-11-02', expires_on: '2028-11-30',
      confidence: 'high', instructions_detected: false, sensitive_numbers_visible: false, matches_expected: null, notes: null,
    },
  });
  const upload = { company_id: 'company-1', subject_id: 'person-1', uploaded_by: 'user-1', claimed_type: null, bytes: SAMPLE.pdf() };
  const { document } = await processUpload({ repo, store, keys, scanner: new FakeScanner(), reader }, upload, candidatesFor(pack, 'person'));
  await approveUpload({ repo, store }, {
    documentId: document.id, reviewerUserId: 'user-admin', pack, subjectKind: 'person', sensitiveNumbersVisible: false,
    values: {
      credential_type: 'mi-afc.dcs.cpr', issuer_name: 'Example CPR Training Co.', issued_on: '2026-11-02', expires_on: '2028-11-30',
      issuer_time_zone: 'America/Detroit', source_id: 'uploaded_certificate',
    },
  });
  const checker = new FakeChecker();
  const log = new InMemoryAccessLog();
  const deps = { repo, store, keys, log, checker, linkSecret: SECRET, now: () => NOW };
  return { deps, document, checker, log };
}

describe('viewing and printing kept documents', () => {
  it('gives an allowed person a short link, logs the view, and returns the original', async () => {
    const { deps, document, checker, log } = await keptDocument();
    checker.allowed.add(`user-admin|${document.id}`);
    const token = await requestDocumentAccess(deps, { userId: 'user-admin', documentId: document.id, action: 'print' });
    const opened = await openDocument(deps, token);
    expect(new TextDecoder().decode(opened.bytes.subarray(0, 4))).toBe('%PDF');
    expect(log.entries).toEqual([{ company_id: 'company-1', document_id: document.id, user_id: 'user-admin', action: 'print', accessed_at: NOW }]);
    expect(opened.headers).toMatchObject({
      'Content-Type': 'application/pdf',
      'Cache-Control': 'private, no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    expect(opened.headers['Content-Disposition']).toMatch(/^inline;/);
  });

  it('marks a download as an attachment', async () => {
    const { deps, document, checker } = await keptDocument();
    checker.allowed.add(`user-admin|${document.id}`);
    const token = await requestDocumentAccess(deps, { userId: 'user-admin', documentId: document.id, action: 'download' });
    expect((await openDocument(deps, token)).headers['Content-Disposition']).toMatch(/^attachment;/);
  });

  it('refuses someone who may not see the document', async () => {
    const { deps, document } = await keptDocument();
    await expect(requestDocumentAccess(deps, { userId: 'user-stranger', documentId: document.id, action: 'view' })).rejects.toThrow(AccessDenied);
    await expect(requestDocumentAccess(deps, { userId: '', documentId: document.id, action: 'view' })).rejects.toThrow(AccessDenied);
  });

  it('refuses an expired link, a forged link, and a link after access was removed', async () => {
    const { deps, document, checker, log } = await keptDocument();
    checker.allowed.add(`user-admin|${document.id}`);
    const token = await requestDocumentAccess(deps, { userId: 'user-admin', documentId: document.id, action: 'view' });

    const later = { ...deps, now: () => new Date(NOW.getTime() + (ACCESS_LINK_SECONDS + 1) * 1000) };
    await expect(openDocument(later, token)).rejects.toThrow(/expired/);
    await expect(openDocument({ ...deps, linkSecret: SECRET + 'x' }, token)).rejects.toThrow(AccessDenied);

    checker.allowed.clear();
    await expect(openDocument(deps, token)).rejects.toThrow(/do not have access/);
    expect(log.entries).toHaveLength(0);
  });

  it('does not decrypt anything if the access log cannot be written', async () => {
    const { deps, document, checker } = await keptDocument();
    checker.allowed.add(`user-admin|${document.id}`);
    const token = await requestDocumentAccess(deps, { userId: 'user-admin', documentId: document.id, action: 'view' });
    const brokenLog = { record: async () => { throw new Error('database down'); } };
    await expect(openDocument({ ...deps, log: brokenLog }, token)).rejects.toThrow(/database down/);
  });

  it('says so when the original is no longer kept', async () => {
    const { deps, document, checker } = await keptDocument();
    checker.allowed.add(`user-admin|${document.id}`);
    const token = await requestDocumentAccess(deps, { userId: 'user-admin', documentId: document.id, action: 'view' });
    await deps.repo.updateDocument(document.id, { storage_path: null });
    await expect(openDocument(deps, token)).rejects.toThrow(/no longer kept/);
    await expect(requestDocumentAccess(deps, { userId: 'user-admin', documentId: document.id, action: 'view' })).rejects.toThrow(/no longer kept/);
  });
});
