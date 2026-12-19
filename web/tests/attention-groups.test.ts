/**
 * attention-groups.test.ts — checks how the Overview groups "needs
 * attention" items by record (src/lib/attention-groups.ts).
 * Run with "npm test" in web/.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countsText, groupAttention } from '../src/lib/attention-groups.ts';
import type { Status } from '../src/lib/format.ts';

/** person / home — small builders for test records. */
const person = (id: string, name: string, login: string | null = null) => ({ id, kind: 'person', display_name: name, account_user_id: login });
const home = (id: string, name: string) => ({ id, kind: 'home', display_name: name, account_user_id: null });

/** items — takes a record and some statuses, returns one item per status. */
function items(subject: ReturnType<typeof person>, statuses: Status[]) {
  return statuses.map((status, i) => ({ subject, result: { requirement_id: `${subject.id}-req-${i}`, status } }));
}

test('the owner\'s own record gets a group even when others have many more problems', () => {
  // The bug this fixes: a home and a new staff member had more than 25
  // problems between them, so a flat list cut off at 25 hid the owner.
  const maple = home('h1', 'Maple House');
  const alex = person('p1', 'Alex', 'login-alex');
  const zoe = person('p2', 'Zoe Owner', 'login-owner');
  const all = [
    ...items(maple, Array(10).fill('missing')),
    ...items(alex, Array(22).fill('missing')),
    ...items(zoe, ['missing', 'missing', 'missing']),
  ];
  const groups = groupAttention(all, ['home', 'person'], 'login-owner');

  assert.equal(groups.length, 3);
  // Homes first, then the signed-in person's own record, then other people.
  assert.deepEqual(
    groups.map((g) => g.subject.display_name),
    ['Maple House', 'Zoe Owner', 'Alex'],
  );
  assert.equal(groups[1].isMine, true);
  assert.equal(groups[1].items.length, 3);
  assert.equal(groups[2].isMine, false);
});

test('within a kind, worse status comes first, then more problems, then name', () => {
  const a = person('a', 'Ann');
  const b = person('b', 'Bea');
  const c = person('c', 'Cal');
  const groups = groupAttention(
    [...items(a, ['missing']), ...items(b, ['expiring_soon', 'expiring_soon', 'expiring_soon']), ...items(c, ['expired'])],
    ['home', 'person'],
    null,
  );
  assert.deepEqual(
    groups.map((g) => g.subject.display_name),
    ['Cal', 'Ann', 'Bea'],
  );
});

test('counts list the worst status first and read as plain words', () => {
  const a = person('a', 'Ann');
  const [group] = groupAttention(items(a, ['missing', 'expired', 'missing', 'needs_review']), ['person'], null);
  assert.equal(group.worst, 'expired');
  assert.deepEqual(group.counts, [
    ['expired', 1],
    ['missing', 2],
    ['needs_review', 1],
  ]);
  assert.equal(countsText(group.counts), '1 expired, 2 missing, 1 needs review');
});

test('no items means no groups', () => {
  assert.deepEqual(groupAttention([], ['home', 'person'], 'x'), []);
});
