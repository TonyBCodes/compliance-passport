/**
 * record-summary.test.ts — checks the counts in a record's summary
 * dashboard (src/lib/record-summary.ts). Run with "npm test" in web/.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { percentGood, summarizeRecord } from '../src/lib/record-summary.ts';
import type { Status } from '../src/lib/format.ts';

/** results — takes statuses, returns one engine result per status. */
const results = (statuses: Status[]) => statuses.map((status) => ({ status }));

test('counts each status once, and never counts rules that do not apply', () => {
  const s = summarizeRecord(
    results(['met', 'met', 'upcoming', 'expiring_soon', 'expired', 'missing', 'blocked', 'needs_review', 'not_applicable']),
    [],
    [],
  );
  assert.equal(s.total, 8);
  assert.equal(s.good, 2);
  assert.equal(s.notDueYet, 1);
  assert.equal(s.expiringSoon, 1);
  assert.equal(s.expired, 1);
  assert.equal(s.missing, 2);
  assert.equal(s.needsAttention, 1);
});

test('records on file count only verified, current ones; uploads waiting are counted', () => {
  const s = summarizeRecord(
    [],
    [
      { review_status: 'verified', replaced_by: null },
      { review_status: 'verified', replaced_by: 'newer' },
      { review_status: 'rejected', replaced_by: null },
    ],
    [{ status: 'awaiting_review' }, { status: 'verified' }, { status: 'rejected' }],
  );
  assert.equal(s.recordsOnFile, 1);
  assert.equal(s.uploadsWaiting, 1);
  assert.equal(s.uploadsTotal, 3);
});

test('percent good treats "not due yet" as fine, and an empty record as 100%', () => {
  assert.equal(percentGood(summarizeRecord(results(['met', 'upcoming', 'missing', 'expired']), [], [])), 50);
  assert.equal(percentGood(summarizeRecord([], [], [])), 100);
});

test('a tile shows exactly the rows it counts', async () => {
  const { statusMatches, documentMatches, parseFilter } = await import('../src/lib/record-summary.ts');
  const statuses: Status[] = ['met', 'upcoming', 'expiring_soon', 'expired', 'missing', 'blocked', 'needs_review'];
  const s = summarizeRecord(results(statuses), [], [{ status: 'awaiting_review' }, { status: 'verified' }]);
  assert.equal(statuses.filter((st) => statusMatches(st, 'good')).length, s.good);
  assert.equal(statuses.filter((st) => statusMatches(st, 'not_due')).length, s.notDueYet);
  assert.equal(statuses.filter((st) => statusMatches(st, 'expiring')).length, s.expiringSoon);
  assert.equal(statuses.filter((st) => statusMatches(st, 'expired')).length, s.expired);
  assert.equal(statuses.filter((st) => statusMatches(st, 'missing')).length, s.missing);
  assert.equal(['awaiting_review', 'verified'].filter((d) => documentMatches(d, 'review')).length, s.uploadsWaiting);
  assert.equal(['awaiting_review', 'verified'].filter((d) => documentMatches(d, 'uploads')).length, s.uploadsTotal);
  // Anything typed into the address that is not a filter means "show all".
  assert.equal(parseFilter('expired'), 'expired');
  assert.equal(parseFilter('<script>'), null);
  assert.equal(parseFilter(undefined), null);
});
