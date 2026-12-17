/**
 * unique-keys.test.ts — checks the duplicate-check fingerprints
 * (src/lib/unique-keys.ts): answers that mean the same thing get the same
 * fingerprint, different ones don't, and blanks are never checked.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { duplicateMessage, normalizeValue, uniqueKeysFor, type UniqueRuleDef } from '../src/lib/unique-keys.ts';

// Same shape as the Michigan AFC pack's home rules.
const RULES: UniqueRuleDef[] = [
  { id: 'address', description: 'd', attributes: ['street_address', 'zip_code'], across: 'company', normalize: 'address', message: 'Same address.' },
  { id: 'facility_license', description: 'd', attributes: ['facility_license_number'], across: 'all_companies', normalize: 'code', message: 'Same license.' },
];

/** keys — fingerprints for a home with these answers. */
const keys = (attrs: Record<string, unknown>) => uniqueKeysFor('us-mi-afc', 'home', RULES, attrs);

test('tidying: case, punctuation, extra spaces and street words do not matter', () => {
  assert.equal(normalizeValue('  123 North Main Street, Apt. 4 ', 'address'), '123 n main st apt 4');
  assert.equal(normalizeValue('123 N. MAIN ST  apt 4', 'address'), '123 n main st apt 4');
  assert.equal(normalizeValue('al-63 0012345', 'code'), 'AL630012345');
  assert.equal(normalizeValue('Hello,   World', 'text'), 'hello world');
});

test('the same address written two ways gets the same fingerprint', () => {
  const a = keys({ street_address: '123 North Main Street', zip_code: '48201' });
  const b = keys({ street_address: '123 n. main st', zip_code: ' 48201 ' });
  assert.equal(a.length, 1);
  assert.deepEqual(a, b);
  assert.equal(a[0]!.key_name, 'us-mi-afc:home:address');
  assert.equal(a[0]!.scope, 'company');
  assert.match(a[0]!.value_hash, /^[0-9a-f]{64}$/);
});

test('a different house number or ZIP code is a different home', () => {
  const base = keys({ street_address: '123 Main St', zip_code: '48201' })[0]!.value_hash;
  assert.notEqual(keys({ street_address: '125 Main St', zip_code: '48201' })[0]!.value_hash, base);
  assert.notEqual(keys({ street_address: '123 Main St', zip_code: '48202' })[0]!.value_hash, base);
});

test('blank answers are not checked (e.g. a license still being applied for)', () => {
  assert.deepEqual(keys({ street_address: '123 Main St' }), []); // no ZIP yet
  const withLicense = keys({ street_address: '1 A St', zip_code: '1', facility_license_number: 'AS630012345' });
  assert.equal(withLicense.length, 2);
  assert.equal(withLicense[1]!.scope, 'all_companies');
  assert.equal(keys({ street_address: '1 A St', zip_code: '1', facility_license_number: ' - ' }).length, 1);
});

test('the same text under two rules never looks like the same fingerprint', () => {
  const rules: UniqueRuleDef[] = [
    { ...RULES[1]!, id: 'one' },
    { ...RULES[1]!, id: 'two' },
  ];
  const [a, b] = uniqueKeysFor('p', 'home', rules, { facility_license_number: 'X1' });
  assert.notEqual(a!.value_hash, b!.value_hash);
});

test('the database error is turned into the pack message for that rule', () => {
  assert.equal(duplicateMessage('duplicate_key:us-mi-afc:home:facility_license', 'us-mi-afc', 'home', RULES), 'Same license.');
  assert.equal(duplicateMessage('some other error', 'us-mi-afc', 'home', RULES), null);
});
