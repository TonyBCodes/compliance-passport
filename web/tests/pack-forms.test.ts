/**
 * pack-forms.test.ts — checks that form answers become subject attributes
 * only as the rule pack allows (src/lib/pack-forms.ts).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attributesFromForm, isIsoDateText, type AttributeDef } from '../src/lib/pack-forms.ts';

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
