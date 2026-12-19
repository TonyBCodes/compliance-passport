/**
 * password-reset.test.ts — proves the "Forgot password" checks behave.
 * Runs with Node's built-in test runner: `npm test` inside web/.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkNewPassword,
  hasFreshRecovery,
  looksLikeTokenHash,
  RECOVERY_WINDOW_SECONDS,
} from '../src/lib/password-reset.ts';

test('accepts a long enough password typed the same twice', () => {
  assert.equal(checkNewPassword('correct horse battery', 'correct horse battery'), null);
});

test('refuses short, overlong, or mismatched passwords', () => {
  assert.match(checkNewPassword('short', 'short')!, /at least 10/);
  const tooLong = 'a'.repeat(73);
  assert.match(checkNewPassword(tooLong, tooLong)!, /72/);
  assert.match(checkNewPassword('long enough one', 'long enough two')!, /did not match/);
});

test('a session from a reset link opened a minute ago may set a password', () => {
  const now = 1_800_000_000;
  const claims = { amr: [{ method: 'recovery', timestamp: now - 60 }] };
  assert.equal(hasFreshRecovery(claims, now), true);
});

test('an old reset session, or a normal log-in, may not', () => {
  const now = 1_800_000_000;
  const stale = { amr: [{ method: 'recovery', timestamp: now - RECOVERY_WINDOW_SECONDS - 1 }] };
  const password = { amr: [{ method: 'password', timestamp: now - 5 }] };
  const future = { amr: [{ method: 'recovery', timestamp: now + 3600 }] };
  assert.equal(hasFreshRecovery(stale, now), false);
  assert.equal(hasFreshRecovery(password, now), false);
  assert.equal(hasFreshRecovery(future, now), false);
  assert.equal(hasFreshRecovery(null, now), false);
  assert.equal(hasFreshRecovery({ amr: 'recovery' }, now), false);
  assert.equal(hasFreshRecovery({ amr: [{ method: 'recovery', timestamp: 'yesterday' }] }, now), false);
});

test('token_hash must look like a Supabase token', () => {
  assert.equal(looksLikeTokenHash('pkce_0123456789abcdef0123456789abcdef'), true);
  assert.equal(looksLikeTokenHash('0123456789abcdef0123456789abcdef0123456789abcdef0123456789'), true);
  assert.equal(looksLikeTokenHash(null), false);
  assert.equal(looksLikeTokenHash('short'), false);
  assert.equal(looksLikeTokenHash('<script>alert(1)</script>xxxxxxxx'), false);
  assert.equal(looksLikeTokenHash('a'.repeat(200)), false);
});
