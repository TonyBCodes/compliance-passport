/**
 * upload-limits.test.ts — proves the daily upload limits let normal use
 * through and stop a flood (security audit, Dec 18, 2026 ET).
 * Runs with Node's built-in test runner: `npm test` inside web/.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_UPLOADS_PER_COMPANY_PER_DAY, MAX_UPLOADS_PER_PERSON_PER_DAY, uploadLimitReason } from '../src/lib/upload-limits.ts';

test('normal use is never limited', () => {
  assert.equal(uploadLimitReason({ person: 0, company: 0 }), null);
  assert.equal(uploadLimitReason({ person: 5, company: 60 }), null);
  assert.equal(uploadLimitReason({ person: MAX_UPLOADS_PER_PERSON_PER_DAY - 1, company: MAX_UPLOADS_PER_COMPANY_PER_DAY - 1 }), null);
});

test('one person reaching the daily limit is stopped, with a plain reason', () => {
  const reason = uploadLimitReason({ person: MAX_UPLOADS_PER_PERSON_PER_DAY, company: 10 });
  assert.match(reason ?? '', /You have uploaded \d+ files in the last 24 hours/);
});

test('a whole company reaching its daily limit is stopped', () => {
  const reason = uploadLimitReason({ person: 1, company: MAX_UPLOADS_PER_COMPANY_PER_DAY });
  assert.match(reason ?? '', /Your company has uploaded \d+ files/);
});
