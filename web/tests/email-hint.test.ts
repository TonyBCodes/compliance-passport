/**
 * email-hint.test.ts — checks the email hint matches the database's
 * preview_company_invite format (src/lib/email-hint.ts).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emailHint } from '../src/lib/email-hint.ts';

test('keeps the first letter and the domain, lower case', () => {
  assert.equal(emailHint('Office@Maple.Example'), 'o***@maple.example');
});

test('a value with no name part gives an empty hint', () => {
  assert.equal(emailHint('@maple.example'), '');
  assert.equal(emailHint(''), '');
});
