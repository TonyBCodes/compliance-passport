/**
 * company-details.test.ts — checks how the optional company details are
 * read from a form (src/lib/company-details.ts).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { companyDetailsFromForm } from '../src/lib/company-details.ts';

test('filled boxes are trimmed; blank boxes become null', () => {
  const f = new FormData();
  f.append('legal_name', '  Maple Care Homes LLC ');
  f.append('phone', '');
  f.append('mailing_city', 'Detroit');
  f.append('approx_location_count', '4');
  assert.deepEqual(companyDetailsFromForm(f), {
    legal_name: 'Maple Care Homes LLC',
    phone: null,
    mailing_street: null,
    mailing_city: 'Detroit',
    mailing_region: null,
    mailing_postal_code: null,
    approx_location_count: 4,
  });
});

test('a home count that is not a whole number from 1 to 10,000 is left out', () => {
  for (const bad of ['0', '-2', '2.5', 'lots', '10001']) {
    const f = new FormData();
    f.append('approx_location_count', bad);
    assert.equal(companyDetailsFromForm(f).approx_location_count, null, bad);
  }
});

test('text longer than the database allows is cut to fit', () => {
  const f = new FormData();
  f.append('phone', '1'.repeat(100));
  assert.equal(companyDetailsFromForm(f).phone!.length, 40);
});
