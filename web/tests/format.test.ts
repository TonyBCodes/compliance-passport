/**
 * format.test.ts — checks the small text helpers the dashboard uses
 * (src/lib/format.ts). Run with "npm test" in web/.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatDate, formatMoment, friendlyReason, humanize, relativeDays, worstStatus } from '../src/lib/format.ts';

test('formatDate shows calendar dates without shifting the day', () => {
  assert.equal(formatDate('2028-01-31'), 'Jan 31, 2028');
  assert.equal(formatDate('2026-12-01'), 'Dec 1, 2026');
  assert.equal(formatDate(null), '—');
});

test('formatMoment shows US Eastern time', () => {
  // 02:30 UTC on Dec 16 is 9:30 PM on Dec 15 in New York.
  assert.equal(formatMoment('2026-12-16T02:30:00Z'), 'Dec 15, 2026, 9:30 PM ET');
  assert.equal(formatMoment(null), '—');
});

test('worstStatus picks the most serious status', () => {
  assert.equal(worstStatus([]), 'not_applicable');
  assert.equal(worstStatus(['met', 'expiring_soon', 'upcoming']), 'expiring_soon');
  assert.equal(worstStatus(['met', 'expired', 'missing']), 'expired');
});

test('relativeDays and humanize read naturally', () => {
  assert.equal(relativeDays(12), 'in 12 days');
  assert.equal(relativeDays(-3), '3 days ago');
  assert.equal(relativeDays(0), 'today');
  assert.equal(humanize('direct_care_staff'), 'Direct care staff');
});

test('friendlyReason hides internal record ids', () => {
  assert.equal(
    friendlyReason('Credential a0eb6671-a750-46d2-bdfd-39ebd7da133a ends on 2027-01-05, in 21 day(s).'),
    'The record on file ends on 2027-01-05, in 21 day(s).',
  );
});
