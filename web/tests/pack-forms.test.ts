/**
 * pack-forms.test.ts — checks that form answers become subject attributes
 * only as the rule pack allows (src/lib/pack-forms.ts).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attributesFromForm, isIsoDateText, requiredProblems, type AttributeDef, type LinkTypeDef } from '../src/lib/pack-forms.ts';

const DEFS: Record<string, AttributeDef> = {
  roles: { type: 'list', description: 'roles', values: ['direct_care_staff', 'medication_staff'] },
  specially_certified: { type: 'boolean', description: 'flag' },
  beds: { type: 'number', description: 'beds' },
  county: { type: 'choice', description: 'county', values: ['wayne', 'oakland'] },
};

test('keeps only values the pack allows', () => {
  const f = new FormData();
  f.append('attr:roles', 'direct_care_staff');
  f.append('attr:roles', 'made_up_role');
  f.append('attr:county', 'nowhere');
  f.append('attr:beds', '6');
  assert.deepEqual(attributesFromForm(DEFS, f), { roles: ['direct_care_staff'], specially_certified: false, beds: 6 });
});

test('a ticked box is true; an unticked one is false', () => {
  const f = new FormData();
  f.append('attr:specially_certified', 'on');
  f.append('attr:county', 'wayne');
  assert.deepEqual(attributesFromForm(DEFS, f), { roles: [], specially_certified: true, county: 'wayne' });
});

test('ignores fields the pack does not declare (e.g. an SSN someone sneaks in)', () => {
  const f = new FormData();
  f.append('attr:ssn', '000-00-0000');
  assert.equal('ssn' in attributesFromForm(DEFS, f), false);
});

test('isIsoDateText accepts real dates only', () => {
  assert.equal(isIsoDateText('2026-12-15'), true);
  assert.equal(isIsoDateText('2026-02-30'), false);
  assert.equal(isIsoDateText('12/15/2026'), false);
});

// ---------------------------------------------------------------------------
// requiredProblems: the owner's rule that staff need at least one role and
// at least one home they work at, read from the pack's "required" flags.
// ---------------------------------------------------------------------------

const STAFF_ATTRS: Record<string, AttributeDef> = {
  roles: { type: 'list', description: 'roles', values: ['direct_care_staff'], required: true },
  nickname: { type: 'text', description: 'optional' },
};
const STAFF_LINKS: Record<string, LinkTypeDef> = {
  works_at: { from: 'person', to: 'home', description: 'works at', required: true },
};

test('no role and no home: both problems are listed', () => {
  const problems = requiredProblems(STAFF_ATTRS, { roles: [] }, STAFF_LINKS, { works_at: 0 });
  assert.deepEqual(problems, ['Pick at least one role.', 'Pick at least one home for "works at".']);
});

test('a role but no home: only the home problem', () => {
  const problems = requiredProblems(STAFF_ATTRS, { roles: ['direct_care_staff'] }, STAFF_LINKS, { works_at: 0 });
  assert.deepEqual(problems, ['Pick at least one home for "works at".']);
});

test('a home but no role: only the role problem (a missing count counts as zero)', () => {
  assert.deepEqual(requiredProblems(STAFF_ATTRS, {}, STAFF_LINKS, { works_at: 1 }), ['Pick at least one role.']);
  assert.deepEqual(requiredProblems(STAFF_ATTRS, { roles: ['direct_care_staff'] }, STAFF_LINKS, {}), ['Pick at least one home for "works at".']);
});

test('at least one role and one home: nothing to fix', () => {
  assert.deepEqual(requiredProblems(STAFF_ATTRS, { roles: ['direct_care_staff'] }, STAFF_LINKS, { works_at: 2 }), []);
});

test('nothing is required when the pack does not say so', () => {
  assert.deepEqual(requiredProblems({ nickname: STAFF_ATTRS.nickname }, {}, { works_at: { ...STAFF_LINKS.works_at, required: false } }, {}), []);
});

test('a role the pack does not allow is dropped, so it cannot satisfy the rule', () => {
  const f = new FormData();
  f.append('attr:roles', 'made_up_role');
  const attrs = attributesFromForm(STAFF_ATTRS, f);
  assert.deepEqual(requiredProblems(STAFF_ATTRS, attrs, STAFF_LINKS, { works_at: 1 }), ['Pick at least one role.']);
});
