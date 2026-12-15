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
    `insert into documents (company_id, subject_id, status, media_type, size_bytes, storage_path)
     values ($1, $2, 'awaiting_review', 'image/png', 99, 'a/b') returning id`,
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
  await rows(`insert into auth.users (id) values ($1), ($2), ($3)`, [OWNER_A, VIEWER_A, OWNER_B]);

  await asUser(OWNER_A);
  [{ id: companyA }] = (await rows<{ id: string }>(`select public.create_company('Acme (test)') as id`)) as [{ id: string }];
  const [s] = await rows<{ id: string }>(
    `insert into subjects (company_id, kind, display_name, time_zone) values ($1, 'person', 'Worker', 'America/Detroit') returning id`,
    [companyA],
  );
  subjectA = s!.id;
  await rows(`insert into company_members (company_id, user_id, role) values ($1, $2, 'viewer')`, [companyA, VIEWER_A]);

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
    ).rejects.toThrow(/check constraint/);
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
