/**
 * safe-next.test.ts — proves the "?next=" cleaner blocks open redirects.
 * Runs with Node's built-in test runner: `npm test` inside web/.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safeNext } from '../src/lib/safe-next.ts';

test('keeps normal paths inside the site', () => {
  assert.equal(safeNext('/app'), '/app');
  assert.equal(safeNext('/app/homes/3'), '/app/homes/3');
});

test('falls back to /app when missing', () => {
  assert.equal(safeNext(undefined), '/app');
  assert.equal(safeNext(null), '/app');
  assert.equal(safeNext(''), '/app');
});

test('blocks links that would leave the site', () => {
  assert.equal(safeNext('https://evil.example'), '/app');
  assert.equal(safeNext('//evil.example'), '/app');
  assert.equal(safeNext('/\\evil.example'), '/app');
  assert.equal(safeNext('javascript:alert(1)'), '/app');
});
