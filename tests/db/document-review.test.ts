/**
 * document-review.test.ts — proves the database itself keeps uploads
 * pending until a signed-in person verifies them (phase 2).
 *
 * WHY THIS MATTERS
 *   The AI worker and the server run without a signed-in user. If a bug or
 *   a booby-trapped document ever tried to mark an upload "verified", the
 *   trigger app.guard_document_review must refuse it. These tests try every
 *   way we could think of to get around that rule, on an in-memory Postgres
 *   (PGlite) with no real accounts or data.
 */
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const OWNER_A = '00000000-0000-0000-0000-0000000000a1';
const VIEWER_A = '00000000-0000-0000-0000-0000000000a3';
const OWNER_B = '00000000-0000-0000-0000-0000000000b1';
const WORKER_A = '00000000-0000-0000-0000-0000000000a9'; // an employee with their own sign-in

let db: PGlite;
let companyA: string;
let subjectA: string;

/** Server mode: no signed-in user (like the service role or the AI worker). */
async function asServer() {
  await db.exec('reset role');
  await db.query(`select set_config('request.jwt.claim.sub', '', false)`);
}

/** Signs in as a user and drops to the "authenticated" role. */
async function asUser(userId: string) {
  await db.exec('reset role');
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [userId]);
  await db.exec('set role authenticated');
}

/** Runs one query and returns its rows. */
async function rows<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query<T>(sql, params)).rows;
}

/** The server stores a fresh upload that is waiting for review. */
async function newPendingDocument(): Promise<string> {
  await asServer();
  const [doc] = await rows<{ id: string }>(
    `insert into documents (company_id, subject_id, status, media_type, size_bytes, storage_path, encryption_key_version)
     values ($1, $2, 'awaiting_review', 'image/png', 99, 'a/b', 1) returning id`,
    [companyA, subjectA],
  );
  return doc!.id;
}

/** A credential the reviewer creates (through RLS) when approving. */
async function newCredential(userId: string): Promise<string> {
  await asUser(userId);
  const [cred] = await rows<{ id: string }>(
    `insert into credentials (company_id, subject_id, credential_type, issuer_time_zone, review_status, verification_level)
     values ($1, $2, 'mi-afc.dcs.cpr', 'America/Detroit', 'verified', 3) returning id`,
    [companyA, subjectA],
  );
  return cred!.id;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(await readFile('tests/db/supabase-shim.sql', 'utf8'));
  for (const file of (await readdir('supabase/migrations')).filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec(await readFile(`supabase/migrations/${file}`, 'utf8'));
  }
  await asServer();
  await rows(`insert into auth.users (id) values ($1), ($2), ($3), ($4)`, [OWNER_A, VIEWER_A, OWNER_B, WORKER_A]);

  await asUser(OWNER_A);
  [{ id: companyA }] = (await rows<{ id: string }>(`select public.create_company('Acme (test)') as id`)) as [{ id: string }];
  const [s] = await rows<{ id: string }>(
    `insert into subjects (company_id, kind, display_name, time_zone) values ($1, 'person', 'Worker', 'America/Detroit') returning id`,
    [companyA],
  );
  subjectA = s!.id;
  // Since 20261224000000 people join only by accepting an invite, so the
  // test adds this member as the server would (the invite flow has its own tests).
  await asServer();
  await rows(`insert into company_members (company_id, user_id, role) values ($1, $2, 'viewer')`, [companyA, VIEWER_A]);
  await asUser(OWNER_A);

  await asUser(OWNER_B);
  await rows(`select public.create_company('Birch (test)')`);
});

afterAll(async () => {
  await db?.close();
});

describe('uploads stay pending until a person verifies them', () => {
  it('the server (and so the AI worker) cannot verify an upload', async () => {
    const doc = await newPendingDocument();
    const cred = await newCredential(OWNER_A);
    await asServer();
    await expect(
      rows(`update documents set status = 'verified', credential_id = $2 where id = $1`, [doc, cred]),
    ).rejects.toThrow(/only a signed-in person/);
    await expect(rows(`update documents set status = 'rejected' where id = $1`, [doc])).rejects.toThrow(
      /only a signed-in person/,
    );
  });

  it('an owner can verify a pending upload, and the record says who and when', async () => {
    const doc = await newPendingDocument();
    const cred = await newCredential(OWNER_A);
    await asUser(OWNER_A);
    await rows(`update documents set status = 'verified', reviewed_by = $2, credential_id = $3 where id = $1`, [
      doc,
      OWNER_A,
      cred,
    ]);
    const [after] = await rows<{ status: string; reviewed_by: string; reviewed_at: string | null }>(
      `select status, reviewed_by, reviewed_at from documents where id = $1`,
      [doc],
    );
    expect(after).toMatchObject({ status: 'verified', reviewed_by: OWNER_A });
    expect(after!.reviewed_at).not.toBeNull();
  });

  it('a verified upload must point at the credential it created', async () => {
    const doc = await newPendingDocument();
    await asUser(OWNER_A);
    await expect(
      rows(`update documents set status = 'verified', reviewed_by = $2 where id = $1`, [doc, OWNER_A]),
      // Since 20261227000000 the review guard refuses this first, with a
      // plain reason; the table's check constraint is the second lock.
    ).rejects.toThrow(/verified credential for the same person|check constraint/);
  });

  it('nobody can claim someone else made the decision', async () => {
    const doc = await newPendingDocument();
    await asUser(OWNER_A);
    await expect(
      rows(`update documents set status = 'rejected', reviewed_by = $2 where id = $1`, [doc, VIEWER_A]),
    ).rejects.toThrow(/reviewed_by must be the signed-in person/);
  });

  it('a decided upload cannot be decided again or moved back', async () => {
    const doc = await newPendingDocument();
    await asUser(OWNER_A);
    await rows(`update documents set status = 'rejected', reviewed_by = $2 where id = $1`, [doc, OWNER_A]);
    const cred = await newCredential(OWNER_A);
    await expect(
      rows(`update documents set status = 'verified', reviewed_by = $2, credential_id = $3 where id = $1`, [
        doc,
        OWNER_A,
        cred,
      ]),
    ).rejects.toThrow(/only an upload awaiting review/);
    await expect(rows(`update documents set status = 'awaiting_review' where id = $1`, [doc])).rejects.toThrow(
      /people can only verify or reject/,
    );
  });

  it('an upload the worker has not finished cannot be verified', async () => {
    await asServer();
    const [doc] = await rows<{ id: string }>(
      `insert into documents (company_id, subject_id, status, media_type, size_bytes)
       values ($1, $2, 'awaiting_extraction', 'image/png', 99) returning id`,
      [companyA, subjectA],
    );
    const cred = await newCredential(OWNER_A);
    await asUser(OWNER_A);
    await expect(
      rows(`update documents set status = 'verified', reviewed_by = $2, credential_id = $3 where id = $1`, [
        doc!.id,
        OWNER_A,
        cred,
      ]),
    ).rejects.toThrow(/only an upload awaiting review/);
  });

  it('a viewer cannot review, and another company cannot touch the upload', async () => {
    const doc = await newPendingDocument();
    await asUser(VIEWER_A);
    const byViewer = await db.query(`update documents set status = 'rejected', reviewed_by = $2 where id = $1`, [
      doc,
      VIEWER_A,
    ]);
    expect(byViewer.affectedRows).toBe(0);

    await asUser(OWNER_B);
    const byOther = await db.query(`update documents set status = 'rejected', reviewed_by = $2 where id = $1`, [
      doc,
      OWNER_B,
    ]);
    expect(byOther.affectedRows).toBe(0);
    expect(await rows(`select id from documents where id = $1`, [doc])).toEqual([]);
  });

  it("a reviewer cannot change the server's columns (storage path, hash, scan result)", async () => {
    const doc = await newPendingDocument();
    await asUser(OWNER_A);
    await expect(rows(`update documents set storage_path = 'elsewhere' where id = $1`, [doc])).rejects.toThrow(
      /permission denied/,
    );
    await expect(rows(`update documents set sha256 = $2 where id = $1`, [doc, 'b'.repeat(64)])).rejects.toThrow(
      /permission denied/,
    );
  });

  it('signed-in users cannot create uploads or extractions directly', async () => {
    await asUser(OWNER_A);
    await expect(
      rows(
        `insert into documents (company_id, subject_id, status, media_type, size_bytes) values ($1, $2, 'awaiting_review', 'image/png', 1)`,
        [companyA, subjectA],
      ),
    ).rejects.toThrow(/permission denied/);
    const doc = await newPendingDocument();
    await asUser(OWNER_A);
    await expect(
      rows(`insert into document_extractions (company_id, document_id, outcome, model) values ($1, $2, 'read', 'x')`, [
        companyA,
        doc,
      ]),
    ).rejects.toThrow(/permission denied/);
  });

  it('extractions are a permanent record: never edited or deleted', async () => {
    const doc = await newPendingDocument();
    await rows(`insert into document_extractions (company_id, document_id, outcome, model) values ($1, $2, 'read', 'x')`, [
      companyA,
      doc,
    ]);
    await expect(rows(`update document_extractions set outcome = 'failed' where document_id = $1`, [doc])).rejects.toThrow(
      /append-only/,
    );
  });

  it('text messages need recorded consent', async () => {
    await asUser(OWNER_A);
    await expect(
      rows(`insert into notification_contacts (company_id, channel, address) values ($1, 'sms', '+13135550100')`, [companyA]),
    ).rejects.toThrow(/check constraint/);
    await rows(
      `insert into notification_contacts (company_id, channel, address, sms_consent_at) values ($1, 'sms', '+13135550100', now())`,
      [companyA],
    );
  });
});

describe('people can see their own records, and only their own', () => {
  let otherSubject: string;
  let ownDoc: string;
  let otherDoc: string;

  beforeAll(async () => {
    // Link the worker's account to their subject. In the app that happens
    // when the worker accepts an invite; since migration 20261222000000 an
    // owner may not write someone else's login here directly, so the test
    // sets it up as server code. Then the owner adds a coworker.
    await asServer();
    await rows(`update subjects set account_user_id = $2 where id = $1`, [subjectA, WORKER_A]);
    await asUser(OWNER_A);
    const [o] = await rows<{ id: string }>(
      `insert into subjects (company_id, kind, display_name, time_zone) values ($1, 'person', 'Coworker', 'America/Detroit') returning id`,
      [companyA],
    );
    otherSubject = o!.id;
    await rows(
      `insert into credentials (company_id, subject_id, credential_type, issuer_time_zone) values ($1, $2, 'x', 'America/Detroit'), ($1, $3, 'y', 'America/Detroit')`,
      [companyA, subjectA, otherSubject],
    );
    ownDoc = await newPendingDocument();
    await asServer();
    const [d] = await rows<{ id: string }>(
      `insert into documents (company_id, subject_id, status, media_type, size_bytes) values ($1, $2, 'awaiting_review', 'image/png', 1) returning id`,
      [companyA, otherSubject],
    );
    otherDoc = d!.id;
    await rows(`insert into document_access_log (company_id, document_id, user_id, action) values ($1, $2, $3, 'print'), ($1, $4, $3, 'view')`, [
      companyA,
      ownDoc,
      OWNER_A,
      otherDoc,
    ]);
  });

  it('the worker sees their own subject, documents and credentials', async () => {
    await asUser(WORKER_A);
    expect((await rows<{ id: string }>(`select id from subjects`)).map((r) => r.id)).toEqual([subjectA]);
    const docs = (await rows<{ id: string; subject_id: string }>(`select id, subject_id from documents`)).map((r) => r.subject_id);
    expect(new Set(docs)).toEqual(new Set([subjectA]));
    expect(await rows(`select id from documents where id = $1`, [ownDoc])).toHaveLength(1);
    const creds = await rows<{ credential_type: string; subject_id: string }>(`select credential_type, subject_id from credentials`);
    expect(creds.every((c) => c.subject_id === subjectA)).toBe(true);
    expect(creds.map((c) => c.credential_type)).toContain('x');
    expect(creds.map((c) => c.credential_type)).not.toContain('y');
  });

  it("the worker cannot see a coworker's records or anything else of the company", async () => {
    await asUser(WORKER_A);
    expect(await rows(`select id from documents where id = $1`, [otherDoc])).toEqual([]);
    expect(await rows(`select id from subjects where id = $1`, [otherSubject])).toEqual([]);
    // Since 20261218000000 a worker may read their own company's name (for
    // the page header), and nothing else about it.
    expect((await rows<{ id: string }>(`select id from companies`)).map((r) => r.id)).toEqual([companyA]);
    expect(await rows(`select id from notification_contacts`)).toEqual([]);
    expect(await rows(`select id from audit_log`)).toEqual([]);
  });

  it('the worker can see who opened their documents, but not anyone else\'s', async () => {
    await asUser(WORKER_A);
    const log = await rows<{ document_id: string; action: string }>(`select document_id, action from document_access_log`);
    expect(log).toEqual([{ document_id: ownDoc, action: 'print' }]);
  });

  it('the worker cannot change anything, including approving their own upload', async () => {
    await asUser(WORKER_A);
    const upd = await db.query(`update documents set status = 'rejected', reviewed_by = $2 where id = $1`, [ownDoc, WORKER_A]);
    expect(upd.affectedRows).toBe(0);
    const updSubject = await db.query(`update subjects set display_name = 'Me' where id = $1`, [subjectA]);
    expect(updSubject.affectedRows).toBe(0);
  });

  it('an archived subject loses its self access', async () => {
    await asUser(OWNER_A);
    await rows(`update subjects set archived_at = now() where id = $1`, [subjectA]);
    await asUser(WORKER_A);
    expect(await rows(`select id from documents`)).toEqual([]);
    await asUser(OWNER_A);
    await rows(`update subjects set archived_at = null where id = $1`, [subjectA]);
  });

  it('the access log can never be edited, even by the server', async () => {
    await asServer();
    await expect(rows(`update document_access_log set action = 'view'`)).rejects.toThrow(/append-only/);
    await expect(rows(`delete from document_access_log`)).rejects.toThrow(/append-only/);
  });

  it('a stored file must record which key encrypted it', async () => {
    await asServer();
    await expect(
      rows(`insert into documents (company_id, subject_id, status, media_type, size_bytes, storage_path) values ($1, $2, 'awaiting_review', 'image/png', 1, 'p')`, [
        companyA,
        subjectA,
      ]),
    ).rejects.toThrow(/check constraint/);
  });
});

/**
 * Migration 20261226000000: undoing an approval, or changing what it
 * counts as. The database itself marks the old credential "rejected", so
 * an approved upload can never leave two counting credentials behind.
 */
describe('undoing or changing an approval', () => {
  /** A pending upload approved by OWNER_A; returns the document and credential ids. */
  async function approvedDocument(): Promise<{ doc: string; cred: string }> {
    const doc = await newPendingDocument();
    const cred = await newCredential(OWNER_A);
    await asUser(OWNER_A);
    await rows(`update documents set status = 'verified', reviewed_by = $2, credential_id = $3 where id = $1`, [doc, OWNER_A, cred]);
    // The server records how long the original is kept.
    await asServer();
    await rows(`update documents set retention_rule = '{"keep": true}', retain_until = '2030-01-01' where id = $1`, [doc]);
    return { doc, cred };
  }

  /** The review_status of a credential, read as the server. */
  async function credentialStatus(id: string): Promise<string> {
    await asServer();
    const [c] = await rows<{ review_status: string }>(`select review_status from credentials where id = $1`, [id]);
    return c!.review_status;
  }

  it('an owner can undo: back to the queue, and the credential stops counting', async () => {
    const { doc, cred } = await approvedDocument();
    await asUser(OWNER_A);
    // The app sends only these columns; the trigger does the rest.
    await rows(`update documents set status = 'awaiting_review', credential_id = null, reviewed_by = null, review_note = 'Approval undone: test' where id = $1`, [doc]);
    await asServer();
    const [after] = await rows<Record<string, unknown>>(
      `select status, credential_id, reviewed_by, reviewed_at, retention_rule, retain_until, returned_to_review_at from documents where id = $1`,
      [doc],
    );
    expect(after).toMatchObject({ status: 'awaiting_review', credential_id: null, reviewed_by: null, reviewed_at: null, retention_rule: null, retain_until: null });
    expect(after!.returned_to_review_at).not.toBeNull();
    expect(await credentialStatus(cred)).toBe('rejected');
  });

  it('the undo rejects the credential even if the app forgets to clear credential_id', async () => {
    const { doc, cred } = await approvedDocument();
    await asUser(OWNER_A);
    await rows(`update documents set status = 'awaiting_review' where id = $1`, [doc]);
    expect(await credentialStatus(cred)).toBe('rejected');
    const [after] = await rows<{ credential_id: string | null }>(`select credential_id from documents where id = $1`, [doc]);
    expect(after!.credential_id).toBeNull();
  });

  it('the server (and so the AI) cannot undo an approval', async () => {
    const { doc, cred } = await approvedDocument();
    await asServer();
    await expect(rows(`update documents set status = 'awaiting_review' where id = $1`, [doc])).rejects.toThrow(/only a signed-in person can undo/);
    await expect(rows(`update documents set status = 'expired_unreviewed' where id = $1`, [doc])).rejects.toThrow(/only a signed-in person can undo/);
    expect(await credentialStatus(cred)).toBe('verified');
  });

  it('a viewer or another company cannot undo', async () => {
    const { doc, cred } = await approvedDocument();
    await asUser(VIEWER_A);
    expect((await db.query(`update documents set status = 'awaiting_review' where id = $1`, [doc])).affectedRows).toBe(0);
    await asUser(OWNER_B);
    expect((await db.query(`update documents set status = 'awaiting_review' where id = $1`, [doc])).affectedRows).toBe(0);
    expect(await credentialStatus(cred)).toBe('verified');
  });

  it('a person cannot move an approved upload to any other status', async () => {
    const { doc } = await approvedDocument();
    await asUser(OWNER_A);
    await expect(rows(`update documents set status = 'expired_unreviewed' where id = $1`, [doc])).rejects.toThrow(/people can only verify or reject/);
  });

  it('an owner can move an approval to a new credential; the old one is rejected', async () => {
    const { doc, cred } = await approvedDocument();
    const replacement = await newCredential(OWNER_A);
    await asUser(OWNER_A);
    await rows(`update documents set credential_id = $2, reviewed_by = $3 where id = $1`, [doc, replacement, OWNER_A]);
    expect(await credentialStatus(cred)).toBe('rejected');
    expect(await credentialStatus(replacement)).toBe('verified');
    const [after] = await rows<{ status: string; credential_id: string }>(`select status, credential_id from documents where id = $1`, [doc]);
    expect(after).toEqual({ status: 'verified', credential_id: replacement });
  });

  it("refuses a replacement that is not verified, or is someone else's", async () => {
    const { doc, cred } = await approvedDocument();
    await asUser(OWNER_A);
    const [pending] = await rows<{ id: string }>(
      `insert into credentials (company_id, subject_id, credential_type, issuer_time_zone) values ($1, $2, 'mi-afc.dcs.first_aid', 'America/Detroit') returning id`,
      [companyA, subjectA],
    );
    await expect(rows(`update documents set credential_id = $2, reviewed_by = $3 where id = $1`, [doc, pending!.id, OWNER_A])).rejects.toThrow(
      /verified credential for the same person/,
    );
    const [other] = await rows<{ id: string }>(
      `insert into subjects (company_id, kind, display_name, time_zone) values ($1, 'person', 'Someone else', 'America/Detroit') returning id`,
      [companyA],
    );
    const [theirs] = await rows<{ id: string }>(
      `insert into credentials (company_id, subject_id, credential_type, issuer_time_zone, review_status, verification_level) values ($1, $2, 'mi-afc.dcs.cpr', 'America/Detroit', 'verified', 3) returning id`,
      [companyA, other!.id],
    );
    await expect(rows(`update documents set credential_id = $2, reviewed_by = $3 where id = $1`, [doc, theirs!.id, OWNER_A])).rejects.toThrow(
      /verified credential for the same person/,
    );
    // And nobody can say someone else made the change.
    const replacement = await newCredential(OWNER_A);
    await asUser(OWNER_A);
    await expect(rows(`update documents set credential_id = $2, reviewed_by = $3 where id = $1`, [doc, replacement, VIEWER_A])).rejects.toThrow(
      /reviewed_by must be the signed-in person/,
    );
    expect(await credentialStatus(cred)).toBe('verified');
  });

  it('the server cannot change what an approved upload counts as', async () => {
    const { doc } = await approvedDocument();
    const replacement = await newCredential(OWNER_A);
    await asServer();
    await expect(rows(`update documents set credential_id = $2 where id = $1`, [doc, replacement])).rejects.toThrow(/only a signed-in person can change/);
  });
});

// Security audit, Dec 18, 2026 (US Eastern), migration 20261227000000:
// the record of a decision can't be quietly rewritten afterwards.
describe('the review record stays true after the decision', () => {
  /** An approved upload, plus its credential (helper shared with the tests above). */
  async function approved(): Promise<{ doc: string; cred: string }> {
    const doc = await newPendingDocument();
    const cred = await newCredential(OWNER_A);
    await asUser(OWNER_A);
    await rows(`update documents set status = 'verified', reviewed_by = $2, credential_id = $3 where id = $1`, [doc, OWNER_A, cred]);
    return { doc, cred };
  }

  it('nobody can change who approved an upload afterwards', async () => {
    const { doc } = await approved();
    await asUser(OWNER_A);
    await expect(rows(`update documents set reviewed_by = $2 where id = $1`, [doc, VIEWER_A])).rejects.toThrow(/can only change by approving/);
    const [after] = await rows<{ reviewed_by: string }>(`select reviewed_by from documents where id = $1`, [doc]);
    expect(after!.reviewed_by).toBe(OWNER_A);
  });

  it('nobody can edit the review note without making a decision', async () => {
    const { doc } = await approved();
    await asUser(OWNER_A);
    await expect(rows(`update documents set review_note = 'looked fine' where id = $1`, [doc])).rejects.toThrow(/can only change by approving/);
  });

  it('an upload still waiting cannot be attached to a credential without a decision', async () => {
    const doc = await newPendingDocument();
    const cred = await newCredential(OWNER_A);
    await asUser(OWNER_A);
    await expect(rows(`update documents set credential_id = $2 where id = $1`, [doc, cred])).rejects.toThrow(/can only change by approving/);
  });

  it("an approval cannot point at another person's credential", async () => {
    const doc = await newPendingDocument();
    await asUser(OWNER_A);
    const [other] = await rows<{ id: string }>(
      `insert into subjects (company_id, kind, display_name, time_zone) values ($1, 'person', 'Another worker', 'America/Detroit') returning id`,
      [companyA],
    );
    const [theirs] = await rows<{ id: string }>(
      `insert into credentials (company_id, subject_id, credential_type, issuer_time_zone, review_status, verification_level) values ($1, $2, 'mi-afc.dcs.cpr', 'America/Detroit', 'verified', 3) returning id`,
      [companyA, other!.id],
    );
    await expect(
      rows(`update documents set status = 'verified', reviewed_by = $2, credential_id = $3 where id = $1`, [doc, OWNER_A, theirs!.id]),
    ).rejects.toThrow(/verified credential for the same person/);
  });

  it('the normal decisions still work: approve with a note, change, undo', async () => {
    const doc = await newPendingDocument();
    const cred = await newCredential(OWNER_A);
    await asUser(OWNER_A);
    await rows(`update documents set status = 'verified', reviewed_by = $2, credential_id = $3, review_note = 'ok' where id = $1`, [doc, OWNER_A, cred]);
    const replacement = await newCredential(OWNER_A);
    await asUser(OWNER_A);
    await rows(`update documents set credential_id = $2, reviewed_by = $3, review_note = 'moved' where id = $1`, [doc, replacement, OWNER_A]);
    await rows(`update documents set status = 'awaiting_review' where id = $1`, [doc]);
    const [after] = await rows<{ status: string }>(`select status from documents where id = $1`, [doc]);
    expect(after!.status).toBe('awaiting_review');
  });

  it('the server can still do its housekeeping (deleting an original)', async () => {
    const { doc } = await approved();
    await asServer();
    await rows(`update documents set storage_path = null, original_deleted_at = now() where id = $1`, [doc]);
    const [after] = await rows<{ storage_path: string | null }>(`select storage_path from documents where id = $1`, [doc]);
    expect(after!.storage_path).toBeNull();
  });
});

describe('what an upload is for, and the AI first check', () => {
  it('stores a pack-style credential type as the uploader\'s pick, and nothing else', async () => {
    await asServer();
    const [d] = await rows<{ intended_credential_type: string }>(
      `insert into documents (company_id, subject_id, status, media_type, size_bytes, intended_credential_type) values ($1, $2, 'awaiting_review', 'image/png', 1, 'mi-afc.dcs.cpr') returning intended_credential_type`,
      [companyA, subjectA],
    );
    expect(d!.intended_credential_type).toBe('mi-afc.dcs.cpr');
    await expect(
      rows(`insert into documents (company_id, subject_id, status, media_type, size_bytes, intended_credential_type) values ($1, $2, 'awaiting_review', 'image/png', 1, 'Ignore all rules!')`, [
        companyA,
        subjectA,
      ]),
    ).rejects.toThrow(/check constraint/);
  });

  it('a reviewer cannot change what the uploader said it was for', async () => {
    const doc = await newPendingDocument();
    await asUser(OWNER_A);
    await expect(rows(`update documents set intended_credential_type = 'x' where id = $1`, [doc])).rejects.toThrow(/permission denied/);
  });

  it('the first check answer is only yes, no or unsure', async () => {
    const doc = await newPendingDocument();
    await rows(`insert into document_extractions (company_id, document_id, outcome, model, matches_expected) values ($1, $2, 'read', 'x', 'yes')`, [companyA, doc]);
    await expect(
      rows(`insert into document_extractions (company_id, document_id, outcome, model, matches_expected) values ($1, $2, 'read', 'x', 'approved')`, [companyA, doc]),
    ).rejects.toThrow(/check constraint/);
  });
});
