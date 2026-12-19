/**
 * cron-auth.test.ts — proves the scheduled jobs only run for a caller that
 * sends our CRON_SECRET, and never when the secret is missing or too short.
 * Runs with Node's built-in test runner: `npm test` inside web/.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isCronCaller } from '../src/lib/cron-auth.ts';

const SECRET = 'a-long-enough-test-secret-123';

test('the right secret is let in', () => {
  assert.equal(isCronCaller(`Bearer ${SECRET}`, SECRET), true);
});

test('a wrong, missing or differently written header is refused', () => {
  assert.equal(isCronCaller('Bearer nope', SECRET), false);
  assert.equal(isCronCaller(null, SECRET), false);
  assert.equal(isCronCaller(SECRET, SECRET), false); // no "Bearer "
  assert.equal(isCronCaller(`bearer ${SECRET}`, SECRET), false);
});

test('a missing or short secret always refuses, even an empty header', () => {
  assert.equal(isCronCaller('Bearer ', undefined), false);
  assert.equal(isCronCaller('Bearer ', ''), false);
  assert.equal(isCronCaller('Bearer short', 'short'), false);
});
