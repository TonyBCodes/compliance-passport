/**
 * pack-forms.test.ts — checks that form answers become subject attributes
 * only as the rule pack allows (src/lib/pack-forms.ts).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  attributeLabel,
  attributesFromForm,
  isIsoDateText,
  requiredProblems,
  summaryValues,
  timeZoneFor,
  valueLabel,
  type AttributeDef,
  type LinkTypeDef,
} from '../src/lib/pack-forms.ts';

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

// ---------------------------------------------------------------------------
// Home location fields (owner's ask, Dec 16, 2026): labels, the list
// summary, and the county picking the home's time zone. The definitions
// below copy the shape of the Michigan AFC pack's home fields.
// ---------------------------------------------------------------------------

const HOME_ATTRS: Record<string, AttributeDef> = {
  street_address: { type: 'text', description: 'street', label: 'Street address', required: true },
  city: { type: 'text', description: 'city', label: 'City', required: true, summary: true },
  county: {
    type: 'choice',
    description: 'county',
    label: 'County',
    required: true,
    summary: true,
    values: ['Gogebic', 'St. Clair', 'Wayne'],
    time_zone_by_value: { Gogebic: 'America/Menominee' },
  },
  zip_code: { type: 'text', description: 'zip', label: 'ZIP code', required: true },
  phone: { type: 'text', description: 'phone', label: 'Home phone' },
};

test('labels: the pack label wins; otherwise the id becomes words', () => {
  assert.equal(attributeLabel('zip_code', HOME_ATTRS.zip_code), 'ZIP code');
  assert.equal(attributeLabel('street_address', undefined), 'Street address');
});

test('values: ids become words, but names the pack writes as words stay exactly as written', () => {
  assert.equal(valueLabel('direct_care_staff'), 'Direct care staff');
  // Without this, "St. Clair" would lose its dot.
  assert.equal(valueLabel('St. Clair'), 'St. Clair');
  assert.equal(valueLabel('Wayne'), 'Wayne');
});

test('a home with nothing filled in lists every required field by its label', () => {
  assert.deepEqual(requiredProblems(HOME_ATTRS, {}, {}, {}), [
    'Please fill in Street address.',
    'Please fill in City.',
    'Please fill in County.',
    'Please fill in ZIP code.',
  ]);
});

test('a fully filled-in home has no problems (phone is optional)', () => {
  const answers = { street_address: '1 Main St', city: 'Detroit', county: 'Wayne', zip_code: '48201' };
  assert.deepEqual(requiredProblems(HOME_ATTRS, answers, {}, {}), []);
});

test('the form keeps a county the pack lists, with its dot, and drops one it does not', () => {
  const f = new FormData();
  f.append('attr:county', 'St. Clair');
  f.append('attr:city', '  Port Huron  ');
  assert.deepEqual(attributesFromForm(HOME_ATTRS, f), { city: 'Port Huron', county: 'St. Clair' });
  const g = new FormData();
  g.append('attr:county', 'Narnia');
  assert.deepEqual(attributesFromForm(HOME_ATTRS, g), {});
});

test('time zone: a Central-time county picks its zone; other counties keep the pack zone', () => {
  assert.equal(timeZoneFor(HOME_ATTRS, { county: 'Gogebic' }, 'America/Detroit'), 'America/Menominee');
  assert.equal(timeZoneFor(HOME_ATTRS, { county: 'Wayne' }, 'America/Detroit'), 'America/Detroit');
  // No county yet: still the pack zone, so moving a home back from
  // Gogebic to "not set" does not leave it on Central time.
  assert.equal(timeZoneFor(HOME_ATTRS, {}, 'America/Detroit'), 'America/Detroit');
});

test('time zone: kinds with no zone-picking field (e.g. staff) are left alone', () => {
  assert.equal(timeZoneFor(STAFF_ATTRS, { roles: ['direct_care_staff'] }, 'America/Detroit'), null);
});

test('summary: only fields marked summary, in pack order, skipping blanks', () => {
  assert.deepEqual(summaryValues(HOME_ATTRS, { street_address: '1 Main St', city: 'Detroit', county: 'Wayne' }), ['Detroit', 'Wayne']);
  assert.deepEqual(summaryValues(HOME_ATTRS, { county: 'Wayne', city: '' }), ['Wayne']);
});

// The owner adding themself as staff (owner's ask, Dec 16, 2026 ET): the
// pack's suggested_for_owner answers become the form's starting answers.
test('ownerSuggestedValues pre-ticks only what the pack suggests and allows', async () => {
  const { ownerSuggestedValues } = await import('../src/lib/pack-forms.ts');
  const defs: Record<string, AttributeDef> = {
    roles: { type: 'list', description: 'roles', values: ['direct_care_staff', 'licensee_or_administrator'], suggested_for_owner: ['licensee_or_administrator'] },
    region: { type: 'choice', description: 'region', values: ['north', 'south'], suggested_for_owner: ['south'] },
    // Not an allowed value: skipped rather than pre-ticked.
    shift: { type: 'list', description: 'shift', values: ['day', 'night'], suggested_for_owner: ['weekend'] },
    // No suggestion: left out, so the box starts empty.
    beds: { type: 'number', description: 'beds' },
  };
  assert.deepEqual(ownerSuggestedValues(defs), { roles: ['licensee_or_administrator'], region: 'south' });
});
