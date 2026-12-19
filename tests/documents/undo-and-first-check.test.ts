/**
 * undo-and-first-check.test.ts — the three upload improvements from the
 * owner's ask of Dec 18, 2026 ET, with in-memory stand-ins (tests/doubles):
 *
 *   1. The uploader can say what a document is for. It is saved as a hint
 *      and passed to the AI reader, but nothing counts until a person
 *      approves.
 *   2. The AI "first check" is summed up for the reviewer (firstCheck).
 *   3. A reviewer can undo an approval (back to the queue, credential stops
 *      counting) or change it to another requirement in one step.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { processUpload } from '../../src/documents/pipeline.js';
import { firstCheck } from '../../src/documents/first-check.js';
import type { ExtractionRecord } from '../../src/documents/ports.js';
import { approveUpload, changeApproval, purgeUnreviewed, undoApproval } from '../../src/documents/review.js';
import { evaluate, type LoadedPack } from '../../src/engine/index.js';
import { candidatesFor } from '../../src/extraction/candidates.js';
import type { ReadOutcome } from '../../src/extraction/claude-reader.js';
import type { ExtractedFields } from '../../src/extraction/output-schema.js';
import { FakeDateReader, FakeScanner, InMemoryDocumentRepository, InMemoryDocumentStore, SAMPLE, testKeys } from '../doubles/index.js';
import { miAfc, resultFor } from '../helpers.js';

const REVIEWER = 'user-reviewer';
const CPR = 'mi-afc.dcs.cpr';
const FIRST_AID = 'mi-afc.dcs.first_aid';

let pack: LoadedPack;
beforeAll(async () => {
  pack = await miAfc();
});

/** The AI's fields for a clear CPR card that matches what was uploaded for. */
const fields = (over: Partial<ExtractedFields> = {}): ExtractedFields => ({
  credential_type: CPR,
  issuer_name: 'Example CPR Training Co.',
  issued_on: '2026-11-02',
  expires_on: '2028-11-30',
  confidence: 'high',
  instructions_detected: false,
  sensitive_numbers_visible: false,
  matches_expected: 'yes',
  notes: null,
  ...over,
});

/** A fresh set of stand-ins whose AI reader gives the answer passed in. */
function setup(read: ReadOutcome = { outcome: 'read', model: 'claude-opus-5-5', fields: fields() }) {
  return {
    repo: new InMemoryDocumentRepository(),
    store: new InMemoryDocumentStore(),
    scanner: new FakeScanner(),
    reader: new FakeDateReader(read),
    keys: testKeys(),
  };
}

/** Uploads a PDF "for" the given credential type (or for nothing). */
async function uploadFor(deps: ReturnType<typeof setup>, intended: string | null) {
  const { document } = await processUpload(
    deps,
    {
      company_id: 'company-1',
      subject_id: 'person-1',
      uploaded_by: 'user-worker',
      claimed_type: 'application/pdf',
      bytes: SAMPLE.pdf(),
      intended_credential_type: intended,
    },
    candidatesFor(pack, 'person'),
  );
  return document;
}

/** The values a reviewer confirms for the CPR card. */
const values = {
  credential_type: CPR,
  issuer_name: 'Example CPR Training Co.',
  issued_on: '2026-11-02',
  expires_on: '2028-11-30',
  issuer_time_zone: 'America/Detroit',
  source_id: 'uploaded_certificate',
};

/** Facts for the engine: a direct care worker, working on their own since Nov 1, 2026. */
const facts = {
  subject: { id: 'person-1', kind: 'person', attributes: { roles: ['direct_care_staff'] } },
  events: [{ event_type: 'start_independent_work', occurred_on: '2026-11-01' }],
  as_of: '2026-12-15',
};

/** The engine's status for one requirement, using the stand-in's credentials. */
function statusOf(deps: ReturnType<typeof setup>, requirementId: string) {
  const credentials = deps.repo.credentials.map((c) => ({ ...c, replaced_by: null }));
  return resultFor(evaluate(pack, { ...facts, credentials }), requirementId).status;
}

describe('saying what an upload is for', () => {
  it('is saved on the upload and passed to the AI reader, but creates nothing that counts', async () => {
    const deps = setup();
    const doc = await uploadFor(deps, CPR);
    expect(doc).toMatchObject({ status: 'awaiting_review', intended_credential_type: CPR });
    expect(deps.reader.requests[0]!.expected).toBe(CPR);
    // Still only a suggestion: no credential, CPR still missing.
    expect(deps.repo.credentials).toHaveLength(0);
    expect(statusOf(deps, CPR)).toBe('missing');
  });

  it('a type that is not in the rule pack is never passed to the AI', async () => {
    const deps = setup();
    await uploadFor(deps, 'made.up.type');
    expect(deps.reader.requests[0]!.expected).toBeNull();
  });

  it('saying nothing is fine too', async () => {
    const deps = setup();
    const doc = await uploadFor(deps, null);
    expect(doc.intended_credential_type).toBeNull();
    expect(deps.reader.requests[0]!.expected).toBeNull();
  });
});

describe('the AI first check, summed up for the reviewer', () => {
  const candidates = [
    { credential_type: CPR, name: 'CPR' },
    { credential_type: FIRST_AID, name: 'First aid' },
  ];
  /** An extraction record wrapping the given fields. */
  const read = (f: ExtractedFields): ExtractionRecord => ({
    id: 'e1', company_id: 'c', document_id: 'd', outcome: 'read', model: 'm', fields: f, message: null, created_at: new Date(),
  });
  const today = '2026-12-18';

  it('says "looks right" when the AI agrees and the dates are fine', () => {
    const check = firstCheck({ intended: CPR, extraction: read(fields()), candidates, today });
    expect(check.tone).toBe('good');
    expect(check.findings[0]!.text).toMatch(/Looks like CPR/);
  });

  it('says "probably wrong" when it looks like something else', () => {
    const check = firstCheck({ intended: CPR, extraction: read(fields({ credential_type: FIRST_AID, matches_expected: 'no' })), candidates, today });
    expect(check.tone).toBe('bad');
    expect(check.findings[0]!.text).toMatch(/Uploaded as CPR.*looks more like First aid/);
  });

  it('flags an end date that has already passed', () => {
    const check = firstCheck({ intended: CPR, extraction: read(fields({ issued_on: '2023-01-05', expires_on: '2025-01-31' })), candidates, today });
    expect(check.tone).toBe('bad');
    expect(check.findings.some((f) => /already passed/.test(f.text))).toBe(true);
  });

  it('asks for a closer look when unsure, low confidence, or no dates', () => {
    expect(firstCheck({ intended: CPR, extraction: read(fields({ matches_expected: 'unsure' })), candidates, today }).tone).toBe('warn');
    expect(firstCheck({ intended: CPR, extraction: read(fields({ confidence: 'low' })), candidates, today }).tone).toBe('warn');
    expect(firstCheck({ intended: CPR, extraction: read(fields({ issued_on: null, expires_on: null })), candidates, today }).tone).toBe('warn');
    expect(firstCheck({ intended: null, extraction: read(fields({ matches_expected: null })), candidates, today }).tone).toBe('warn');
  });

  it('warns about a document that tried to give the AI instructions', () => {
    expect(firstCheck({ intended: CPR, extraction: read(fields({ instructions_detected: true })), candidates, today }).tone).toBe('bad');
  });

  it('gives no verdict when the AI did not read it', () => {
    const failed: ExtractionRecord = { ...read(fields()), outcome: 'failed', fields: null, message: 'The automatic date reader is not switched on.' };
    const check = firstCheck({ intended: CPR, extraction: failed, candidates, today });
    expect(check.tone).toBe('none');
    expect(check.findings[0]!.text).toMatch(/not switched on/);
    expect(firstCheck({ intended: CPR, extraction: null, candidates, today }).tone).toBe('none');
  });
});

describe('undoing an approval', () => {
  /** Uploads and approves a CPR card; returns the stand-ins and the document id. */
  async function approved() {
    const deps = setup();
    const doc = await uploadFor(deps, CPR);
    await approveUpload(deps, { documentId: doc.id, reviewerUserId: REVIEWER, pack, subjectKind: 'person', values, sensitiveNumbersVisible: false });
    return { deps, id: doc.id };
  }

  it('sends the upload back to the queue and stops the credential counting', async () => {
    const { deps, id } = await approved();
    expect(statusOf(deps, CPR)).toBe('met');

    const now = new Date('2026-12-19T03:00:00Z');
    await undoApproval({ ...deps, now: () => now }, { documentId: id, reviewerUserId: REVIEWER, reason: 'Wrong person' });

    const doc = (await deps.repo.getDocument(id))!;
    expect(doc).toMatchObject({ status: 'awaiting_review', credential_id: null, reviewed_by: null, retention_rule: null, retain_until: null });
    expect(doc.review_note).toBe('Approval undone: Wrong person');
    expect(doc.returned_to_review_at).toEqual(now);
    // The credential is kept for the audit trail, but rejected.
    expect(deps.repo.credentials).toHaveLength(1);
    expect(deps.repo.credentials[0]!.review_status).toBe('rejected');
    expect(statusOf(deps, CPR)).toBe('missing');
    // The original is still there, so it can be looked at again.
    expect(deps.store.files.size).toBe(1);
  });

  it('can then be approved again, as something else', async () => {
    const { deps, id } = await approved();
    await undoApproval(deps, { documentId: id, reviewerUserId: REVIEWER, reason: 'Picked the wrong type' });
    await approveUpload(deps, {
      documentId: id, reviewerUserId: REVIEWER, pack, subjectKind: 'person', values: { ...values, credential_type: FIRST_AID }, sensitiveNumbersVisible: false,
    });
    expect(statusOf(deps, CPR)).toBe('missing');
    expect(statusOf(deps, FIRST_AID)).toBe('met');
  });

  it('needs a reason, and only works on an approved upload', async () => {
    const { deps, id } = await approved();
    await expect(undoApproval(deps, { documentId: id, reviewerUserId: REVIEWER, reason: '  ' })).rejects.toThrow(/say why/);
    await undoApproval(deps, { documentId: id, reviewerUserId: REVIEWER, reason: 'Mistake' });
    await expect(undoApproval(deps, { documentId: id, reviewerUserId: REVIEWER, reason: 'Again' })).rejects.toThrow(/Only an approved upload/);
    await expect(undoApproval(deps, { documentId: id, reviewerUserId: '', reason: 'x' })).rejects.toThrow(/signed-in person/);
  });

  it('gets a fresh 30 days before the "nobody reviewed it" clean-up', async () => {
    const { deps, id } = await approved();
    // Pretend the upload arrived 40 days ago.
    deps.repo.documents[0]!.created_at = new Date('2026-11-01T12:00:00Z');
    const now = new Date('2026-12-10T12:00:00Z');
    await undoApproval({ ...deps, now: () => now }, { documentId: id, reviewerUserId: REVIEWER, reason: 'Recheck dates' });

    // 10 days after the undo: kept, even though it was uploaded 40+ days ago.
    expect(await purgeUnreviewed({ ...deps, now: () => new Date('2026-12-20T12:00:00Z') })).toBe(0);
    // 31 days after the undo: cleaned up.
    expect(await purgeUnreviewed({ ...deps, now: () => new Date('2027-01-10T12:00:00Z') })).toBe(1);
  });
});

describe('changing an approval to another requirement', () => {
  it('moves it in one step: new credential counts, old one is rejected', async () => {
    const deps = setup();
    const doc = await uploadFor(deps, CPR);
    await approveUpload(deps, { documentId: doc.id, reviewerUserId: REVIEWER, pack, subjectKind: 'person', values, sensitiveNumbersVisible: false });
    const oldId = deps.repo.credentials[0]!.id;

    const result = await changeApproval(deps, {
      documentId: doc.id, reviewerUserId: 'user-other-admin', pack, subjectKind: 'person', values: { ...values, credential_type: FIRST_AID }, sensitiveNumbersVisible: false,
    });

    const after = (await deps.repo.getDocument(doc.id))!;
    expect(after).toMatchObject({ status: 'verified', credential_id: result.credential_id, reviewed_by: 'user-other-admin' });
    expect(deps.repo.credentials.find((c) => c.id === oldId)!.review_status).toBe('rejected');
    expect(deps.repo.credentials.find((c) => c.id === result.credential_id)).toMatchObject({ credential_type: FIRST_AID, review_status: 'verified' });
    expect(statusOf(deps, CPR)).toBe('missing');
    expect(statusOf(deps, FIRST_AID)).toBe('met');
    expect(result.original_kept).toBe(true);
  });

  it("deletes the original when moved to a type the pack says never to keep (driver's license)", async () => {
    const deps = setup();
    const doc = await uploadFor(deps, CPR);
    await approveUpload(deps, { documentId: doc.id, reviewerUserId: REVIEWER, pack, subjectKind: 'person', values, sensitiveNumbersVisible: false });
    expect(deps.store.files.size).toBe(1);
    const result = await changeApproval(deps, {
      documentId: doc.id,
      reviewerUserId: REVIEWER,
      pack,
      subjectKind: 'person',
      values: { ...values, credential_type: 'mi-afc.driver.license', issuer_name: 'Michigan Secretary of State', issued_on: '2024-03-01', expires_on: '2028-03-01' },
      sensitiveNumbersVisible: false,
    });
    expect(result.original_kept).toBe(false);
    expect(deps.store.files.size).toBe(0);
  });

  it('checks the new values against the rule pack, and only works on an approved upload', async () => {
    const deps = setup();
    const doc = await uploadFor(deps, CPR);
    const change = () =>
      changeApproval(deps, { documentId: doc.id, reviewerUserId: REVIEWER, pack, subjectKind: 'person', values: { ...values, credential_type: 'made.up.type' }, sensitiveNumbersVisible: false });
    await expect(change()).rejects.toThrow(/Only an approved upload/);
    await approveUpload(deps, { documentId: doc.id, reviewerUserId: REVIEWER, pack, subjectKind: 'person', values, sensitiveNumbersVisible: false });
    await expect(change()).rejects.toThrow(/not a credential type/);
    // A refused change leaves the first approval counting.
    expect(statusOf(deps, CPR)).toBe('met');
  });
});

describe('the "what is this for?" list', () => {
  it('offers only what applies to this person, or everything when nothing applies yet', async () => {
    const { uploadChoices } = await import('../../src/extraction/candidates.js');
    const credentials: never[] = [];
    const report = evaluate(pack, { ...facts, credentials });
    const applicable = report.results.filter((r) => r.status !== 'not_applicable').map((r) => r.requirement_id);
    const choices = uploadChoices(pack, 'person', applicable).map((c) => c.credential_type);
    expect(choices).toContain(CPR);
    expect(choices.length).toBeLessThanOrEqual(candidatesFor(pack, 'person').length);
    expect(uploadChoices(pack, 'person', [])).toEqual(candidatesFor(pack, 'person'));
  });
});
