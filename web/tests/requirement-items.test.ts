/**
 * requirement-items.test.ts — checks how a record's credentials and uploads
 * are sorted under its requirements (src/lib/requirement-items.ts).
 * Run with "npm test" in web/.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupByRequirement } from '../src/lib/requirement-items.ts';

/** A small pretend rule pack: CPR, first aid (a combined card proves both), and a drill with no credential_type. */
const requirements = [
  { id: 'req.cpr', credential_type: 'cpr', also_satisfied_by: ['cpr_first_aid'] },
  { id: 'req.first_aid', credential_type: 'first_aid', also_satisfied_by: ['cpr_first_aid'] },
  { id: 'req.drill', also_satisfied_by: [] },
];
const shown = ['req.cpr', 'req.first_aid', 'req.drill'];

test('each credential lands under the requirement it proves, a combined card under both', () => {
  const creds = [
    { id: 'c1', credential_type: 'cpr' },
    { id: 'c2', credential_type: 'cpr_first_aid' },
    { id: 'c3', credential_type: 'req.drill' },
  ];
  const { byRequirement, other } = groupByRequirement(shown, requirements, creds, []);
  assert.deepEqual(byRequirement.get('req.cpr')!.credentials.map((c) => c.id), ['c1', 'c2']);
  assert.deepEqual(byRequirement.get('req.first_aid')!.credentials.map((c) => c.id), ['c2']);
  assert.deepEqual(byRequirement.get('req.drill')!.credentials.map((c) => c.id), ['c3']);
  assert.equal(other.credentials.length, 0);
});

test('an approved upload follows its credential, even if the uploader picked something else', () => {
  const creds = [{ id: 'c1', credential_type: 'first_aid' }];
  const docs = [{ id: 'd1', credential_id: 'c1', intended_credential_type: 'cpr' }];
  const { byRequirement } = groupByRequirement(shown, requirements, creds, docs);
  assert.deepEqual(byRequirement.get('req.first_aid')!.documents.map((d) => d.id), ['d1']);
  assert.equal(byRequirement.get('req.cpr')!.documents.length, 0);
});

test("an upload waiting for review shows under the uploader's pick", () => {
  const docs = [{ id: 'd1', credential_id: null, intended_credential_type: 'cpr' }];
  const { byRequirement } = groupByRequirement(shown, requirements, [], docs);
  assert.deepEqual(byRequirement.get('req.cpr')!.documents.map((d) => d.id), ['d1']);
});

test('nothing disappears: unmatched records and uploads go to "other"', () => {
  const creds = [{ id: 'c9', credential_type: 'nurse_license' }];
  const docs = [
    { id: 'd1', credential_id: null, intended_credential_type: null },
    { id: 'd2', credential_id: null, intended_credential_type: 'nurse_license' },
  ];
  const { other } = groupByRequirement(shown, requirements, creds, docs);
  assert.deepEqual(other.credentials.map((c) => c.id), ['c9']);
  assert.deepEqual(other.documents.map((d) => d.id), ['d1', 'd2']);
});
