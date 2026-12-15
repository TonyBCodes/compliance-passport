/**
 * pa-food-truck.test.ts — runs the engine on the Pennsylvania food truck
 * pack (v0.2), which has three layers: statewide rules, one food license
 * per health jurisdiction, and the organizer's event packet.
 *
 * Nothing in the engine changed for this pack. These tests prove the layers
 * behave the way the pack's comments promise: a truck only sees the
 * licenses for the places it sells in, Type 1 and 2 trucks need no food
 * manager, a packet only lists what the organizer asked for, and so on.
 * Data is made up. "Today" is Tuesday, Dec 15, 2026 (US Eastern).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import {
  evaluate,
  loadRulePackFile,
  type CredentialRecord,
  type EvaluationInput,
  type LoadedPack,
  type RelatedSubject,
} from '../src/engine/index.js';
import { credential, resultFor } from './helpers.js';

// The path lives here (not in helpers.ts) so this file does not clash with
// other open pull requests that also edit helpers.ts.
const PA_FOOD_TRUCK_PATH = 'rule-packs/us-pa-food-truck/pa-food-truck-v0.2.yaml';
const TODAY = '2026-12-15';

let pack: LoadedPack;
beforeAll(async () => {
  pack = await loadRulePackFile(PA_FOOD_TRUCK_PATH);
});

/** A reviewed credential that came in as an uploaded document. */
const doc = (type: string, fields: Partial<CredentialRecord> = {}) =>
  credential(type, { source_id: 'uploaded_document', ...fields });

/** The business a truck belongs to, as a linked subject (for related.owned_by.*). */
const owner = (attributes: Record<string, string | boolean | string[]> = {}): RelatedSubject => ({
  link_type: 'owned_by',
  subject: { id: 'biz-1', kind: 'business', attributes },
});

/**
 * truck — builds the facts for one vehicle.
 * Takes: its attributes, plus optional events, credentials and owner.
 * Returns: an EvaluationInput dated "today".
 */
function truck(
  attributes: Record<string, string | boolean | string[]>,
  extra: Partial<EvaluationInput> = {},
): EvaluationInput {
  return {
    subject: { id: 'truck-1', kind: 'vehicle', attributes },
    related: [owner()],
    as_of: TODAY,
    ...extra,
  };
}

/** Lists the requirement ids that apply (anything but not_applicable). */
const applying = (input: EvaluationInput) =>
  evaluate(pack, input)
    .results.filter((r) => r.status !== 'not_applicable')
    .map((r) => r.requirement_id);

describe('PA food truck pack: loading', () => {
  it('loads, and stamps reports with its id and version', () => {
    expect(pack.pack.pack.id).toBe('us-pa-food-truck');
    expect(pack.pack.pack.status).toBe('draft');
    const report = evaluate(pack, truck({ unit_type: 'type_1' }));
    expect(report.pack_version).toBe('0.2.0-draft');
  });
});

describe('Layer 2: one food license per health jurisdiction (no reciprocity)', () => {
  it('a truck in PDA territory needs only the PDA license and plan review', () => {
    const ids = applying(truck({ unit_type: 'type_1', health_jurisdictions: ['pda'] }));
    expect(ids).toContain('pa.vehicle.health_license.pda');
    expect(ids).toContain('pa.vehicle.pda_plan_review');
    expect(ids).not.toContain('allegheny.vehicle.health_permit');
    expect(ids).not.toContain('phl.vehicle.plan_review');
  });

  it('a truck selling in PDA territory AND Allegheny County needs both licenses', () => {
    const ids = applying(truck({ unit_type: 'type_1', health_jurisdictions: ['pda', 'allegheny'] }));
    expect(ids).toContain('pa.vehicle.health_license.pda');
    expect(ids).toContain('allegheny.vehicle.health_permit');
  });

  it('PDA plan review is due 60 days before the first sale', () => {
    const report = evaluate(
      pack,
      truck(
        { unit_type: 'type_4', health_jurisdictions: ['pda'] },
        { events: [{ event_type: 'first_sale', occurred_on: '2027-04-01' }] },
      ),
    );
    expect(resultFor(report, 'pa.vehicle.pda_plan_review').due_on).toBe('2027-01-31');
  });

  it('the PDA license is blocked until the plan review is approved', () => {
    const report = evaluate(
      pack,
      truck(
        { unit_type: 'type_4', health_jurisdictions: ['pda'] },
        {
          events: [{ event_type: 'first_sale', occurred_on: '2026-06-01' }],
          credentials: [doc('pa.vehicle.health_license.pda', { issued_on: '2026-06-01' })],
        },
      ),
    );
    expect(resultFor(report, 'pa.vehicle.health_license.pda').status).toBe('blocked');
  });

  it('a PDA license with no printed end date runs one year from issue (state rule)', () => {
    const report = evaluate(
      pack,
      truck(
        { unit_type: 'type_4', health_jurisdictions: ['pda'] },
        {
          events: [{ event_type: 'first_sale', occurred_on: '2026-06-01' }],
          credentials: [
            doc('pa.vehicle.pda_plan_review', { issued_on: '2026-03-15' }),
            doc('pa.vehicle.health_license.pda', { issued_on: '2026-06-01' }),
          ],
        },
      ),
    );
    const license = resultFor(report, 'pa.vehicle.health_license.pda');
    expect(license.status).toBe('met');
    expect(license.valid_until).toBe('2027-06-01');
  });
});

describe('Layer 1: the food manager certificate', () => {
  it('is needed for Type 3 and Type 4 trucks, but not Type 1 or Type 2', () => {
    for (const unit_type of ['type_3', 'type_4']) {
      expect(applying(truck({ unit_type }))).toContain('pa.vehicle.food_manager_certificate');
    }
    for (const unit_type of ['type_1', 'type_2']) {
      expect(applying(truck({ unit_type }))).not.toContain('pa.vehicle.food_manager_certificate');
    }
  });

  it('is not needed when the owning business is a nonprofit (read across the owned_by link)', () => {
    const input = truck({ unit_type: 'type_4' }, { related: [owner({ nonprofit_operator: true })] });
    expect(applying(input)).not.toContain('pa.vehicle.food_manager_certificate');
  });

  it('gives a new truck 90 days from its first sale', () => {
    const report = evaluate(
      pack,
      truck({ unit_type: 'type_3' }, { events: [{ event_type: 'first_sale', occurred_on: '2026-12-01' }] }),
    );
    const fmc = resultFor(report, 'pa.vehicle.food_manager_certificate');
    expect(fmc.due_on).toBe('2027-03-01');
    expect(fmc.status).toBe('upcoming');
  });
});

describe('Layer 1: the business', () => {
  const business = (attributes: Record<string, string | boolean | string[]>): EvaluationInput => ({
    subject: { id: 'biz-1', kind: 'business', attributes },
    as_of: TODAY,
  });

  it('needs a sales tax license unless the owner says it makes no taxable sales', () => {
    expect(applying(business({}))).toContain('pa.business.sales_tax_license');
    expect(applying(business({ makes_taxable_sales: false }))).not.toContain('pa.business.sales_tax_license');
  });

  it('needs workers compensation only with employees', () => {
    expect(applying(business({ has_employees: true }))).toContain('pa.business.workers_comp');
    expect(applying(business({ has_employees: false }))).not.toContain('pa.business.workers_comp');
  });

  it('sees Philadelphia business licenses only when it sells in Philadelphia', () => {
    expect(applying(business({}))).not.toContain('phl.business.retail_food_license');
    expect(applying(business({ health_jurisdictions: ['philadelphia'] }))).toContain(
      'phl.business.retail_food_license',
    );
  });

  it('never accepts an uploaded W-9 file, only the owner statement (house rule 5)', () => {
    const report = evaluate(pack, {
      ...business({}),
      credentials: [doc('pa.business.w9', { issued_on: '2026-03-03' })],
    });
    const w9 = resultFor(report, 'pa.business.w9');
    expect(w9.status).not.toBe('met');
    expect(w9.warnings.join()).toMatch(/does not accept/);
  });
});

describe('Layer 3: towns and fire', () => {
  it('Bethlehem permit runs to the end of the calendar year it was issued', () => {
    const report = evaluate(
      pack,
      truck(
        { unit_type: 'type_4', municipalities: ['bethlehem'], cooks_with_fire_or_propane: true },
        {
          credentials: [
            doc('pa.vehicle.fire_extinguisher_inspection', { issued_on: '2026-05-01', expires_on: '2027-05-01' }),
            doc('bethlehem.vehicle.mobile_food_vehicle_permit', { issued_on: '2026-05-10' }),
          ],
        },
      ),
    );
    const permit = resultFor(report, 'bethlehem.vehicle.mobile_food_vehicle_permit');
    expect(permit.valid_until).toBe('2026-12-31');
    expect(permit.status).toBe('expiring_soon');
  });

  it('Pittsburgh fire inspection applies only to cooking trucks first selling on or after Jan 1, 2027', () => {
    const base = { unit_type: 'type_4', municipalities: ['pittsburgh'], cooks_with_fire_or_propane: true };
    const newTruck = truck(base, { events: [{ event_type: 'first_sale', occurred_on: '2027-02-01' }] });
    const oldTruck = truck(base, { events: [{ event_type: 'first_sale', occurred_on: '2026-02-01' }] });
    expect(applying(newTruck)).toContain('pittsburgh.vehicle.fire_inspection');
    expect(applying(oldTruck)).not.toContain('pittsburgh.vehicle.fire_inspection');
  });
});

describe('Layer 3: the organizer packet', () => {
  /** One truck's booking at an event, with the organizer's list of asks. */
  const booking = (asks: string[], credentials: CredentialRecord[] = []): EvaluationInput => ({
    subject: {
      id: 'booking-1',
      kind: 'event_booking',
      attributes: { organizer_name: 'County Parks', event_health_jurisdiction: 'allegheny', organizer_asks: asks },
    },
    events: [
      { event_type: 'packet_due', occurred_on: '2027-04-01' },
      { event_type: 'event_day', occurred_on: '2027-05-15' },
    ],
    credentials,
    as_of: TODAY,
  });

  // The Allegheny County Parks example from the owner's research.
  const PARKS = ['w9', 'sales_tax_license', 'health_license', 'certificate_of_insurance'];

  it('lists only the documents the organizer asked for', () => {
    const ids = applying(booking(PARKS));
    expect(ids.sort()).toEqual(
      [
        'event.certificate_of_insurance',
        'event.health_license',
        'event.packet_complete',
        'event.sales_tax_license',
        'event.w9',
      ].sort(),
    );
  });

  it('is complete when each asked-for document is attached (same credential types as the originals)', () => {
    const report = evaluate(
      pack,
      booking(PARKS, [
        credential('event.w9', { source_id: 'owner_statement', verification_level: 2, issued_on: '2026-12-01' }),
        doc('pa.business.sales_tax_license', { issued_on: '2025-01-10' }),
        // The truck's Allegheny permit counts for the health line.
        doc('allegheny.vehicle.health_permit', { issued_on: '2026-06-01', expires_on: '2027-05-31' }),
        credential('pa.business.general_liability_insurance', {
          source_id: 'insurer_certificate',
          issued_on: '2026-08-01',
          expires_on: '2027-08-01',
        }),
      ]),
    );
    expect(resultFor(report, 'event.packet_complete').status).toBe('met');
  });

  it('a generic insurance certificate does NOT satisfy an additional-insured ask', () => {
    const report = evaluate(
      pack,
      booking(
        ['additional_insured'],
        [
          credential('pa.business.general_liability_insurance', {
            source_id: 'insurer_certificate',
            issued_on: '2026-08-01',
            expires_on: '2027-08-01',
          }),
        ],
      ),
    );
    expect(resultFor(report, 'event.additional_insured').status).not.toBe('met');
    expect(resultFor(report, 'event.packet_complete').status).not.toBe('met');
  });

  it('shows the packet as upcoming before its deadline when nothing is attached', () => {
    const report = evaluate(pack, booking(PARKS));
    const line = resultFor(report, 'event.sales_tax_license');
    expect(line.status).toBe('upcoming');
    expect(line.due_on).toBe('2027-04-01');
  });
});
