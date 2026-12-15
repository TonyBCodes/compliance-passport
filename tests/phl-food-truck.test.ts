/**
 * phl-food-truck.test.ts — runs the SAME engine on a completely different
 * industry: Philadelphia food trucks. Nothing in the engine changed to make
 * these pass; only the rule pack is different. That is the point of the
 * project (one engine, many rule packs). Data is made up. "Today" is
 * Tuesday, Dec 15, 2026.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { evaluate, type CredentialRecord, type EvaluationInput, type LoadedPack } from '../src/engine/index.js';
import { credential, phlFoodTruck, resultFor } from './helpers.js';

const TODAY = '2026-12-15';
let pack: LoadedPack;
beforeAll(async () => {
  pack = await phlFoodTruck();
});

/** A credential from the pack's "uploaded_document" source. */
const doc = (type: string, fields: Partial<CredentialRecord> = {}) =>
  credential(type, { source_id: 'uploaded_document', ...fields });

/** A business that applied on Dec 1 and opened on Dec 10. */
function business(credentials: CredentialRecord[]): EvaluationInput {
  return {
    subject: { id: 'biz-1', kind: 'business', attributes: { trade_name: 'Test Tacos' } },
    events: [
      { event_type: 'license_application', occurred_on: '2026-12-01' },
      { event_type: 'start_operating', occurred_on: '2026-12-10' },
    ],
    credentials,
    as_of: TODAY,
  };
}

const prerequisites = (lerIssuedOn: string) => [
  doc('phl.business.commercial_activity_license', { issued_on: '2026-11-01' }),
  doc('phl.business.birt_tax_account', { issued_on: '2026-11-01' }),
  doc('phl.business.license_eligibility_report', { issued_on: lerIssuedOn }),
];

describe('Philadelphia food truck: the business', () => {
  it('is in good standing when the prerequisites and license are on file', () => {
    const report = evaluate(pack, business([
      ...prerequisites('2026-11-20'),
      doc('phl.business.retail_food_license', { issued_on: '2026-12-05' }),
    ]));
    expect(resultFor(report, 'phl.business.license_prerequisites').status).toBe('met');
    const license = resultFor(report, 'phl.business.retail_food_license');
    expect(license.status).toBe('met');
    expect(license.valid_until).toBe('2027-12-05'); // annual fallback from the issue date
  });

  it('refuses a License Eligibility Report dated more than 30 days before the application', () => {
    const report = evaluate(pack, business([
      ...prerequisites('2026-10-15'), // 47 days before Dec 1
      doc('phl.business.retail_food_license', { issued_on: '2026-12-05' }),
    ]));
    const ler = resultFor(report, 'phl.business.license_eligibility_report');
    expect(ler.status).toBe('missing');
    expect(ler.warnings.join()).toMatch(/outside its window/);
    expect(resultFor(report, 'phl.business.license_prerequisites').status).toBe('missing');
  });

  it('blocks the food license when a prerequisite fails (cascade)', () => {
    const report = evaluate(pack, business([
      ...prerequisites('2026-10-15'),
      doc('phl.business.retail_food_license', { issued_on: '2026-12-05' }),
    ]));
    const license = resultFor(report, 'phl.business.retail_food_license');
    expect(license.status).toBe('blocked');
    expect(license.reasons.join()).toMatch(/license_prerequisites is missing/);
  });

  it('shows prerequisites as upcoming before the application is recorded', () => {
    const report = evaluate(pack, { subject: { id: 'biz-2', kind: 'business', attributes: {} }, as_of: TODAY });
    expect(resultFor(report, 'phl.business.license_eligibility_report').status).toBe('upcoming');
  });

  it('stamps the report with the exact rules used', () => {
    const report = evaluate(pack, business([]));
    expect(report.pack_id).toBe('us-pa-phl-food-truck');
    expect(report.pack_version).toBe('0.1.0-draft');
    expect(report.pack_hash).toBe(pack.hash);
  });
});

describe('Philadelphia food truck: a vehicle', () => {
  it('needs a district license only in a special vending district', () => {
    const inDistrict = evaluate(pack, {
      subject: { id: 'truck-1', kind: 'vehicle', attributes: { vending_district: 'university_city' } },
      as_of: TODAY,
    });
    expect(resultFor(inDistrict, 'phl.vehicle.special_vending_district_license').status).toBe('missing');

    const elsewhere = evaluate(pack, { subject: { id: 'truck-2', kind: 'vehicle', attributes: {} }, as_of: TODAY });
    expect(resultFor(elsewhere, 'phl.vehicle.special_vending_district_license').status).toBe('not_applicable');
  });

  it('needs a plan review by the day equipment is installed', () => {
    const report = evaluate(pack, {
      subject: { id: 'truck-3', kind: 'vehicle', attributes: {} },
      events: [{ event_type: 'equipment_install', occurred_on: '2027-01-10' }],
      as_of: TODAY,
    });
    const review = resultFor(report, 'phl.vehicle.plan_review');
    expect(review.status).toBe('upcoming');
    expect(review.due_on).toBe('2027-01-10');
  });

  it('only evaluates vehicle requirements for a vehicle', () => {
    const report = evaluate(pack, { subject: { id: 'truck-4', kind: 'vehicle', attributes: {} }, as_of: TODAY });
    expect(report.results.every((r) => r.requirement_id.startsWith('phl.vehicle.'))).toBe(true);
  });
});
