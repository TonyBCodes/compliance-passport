/**
 * mi-afc.test.ts — runs the engine on the Michigan Adult Foster Care pack
 * with made-up workers and homes (no real people), and checks the statuses
 * match what the rules say. "Today" is fixed at Tuesday, Dec 15, 2026, so
 * the results never change with the calendar.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import {
  evaluate,
  loadCompanyPolicyYaml,
  type CompanyPolicy,
  type EvaluationInput,
  type LoadedPack,
  type Subject,
} from '../src/engine/index.js';
import { credential, miAfc, resultFor } from './helpers.js';

const TODAY = '2026-12-15';
let pack: LoadedPack;
let examplePolicy: CompanyPolicy;
beforeAll(async () => {
  pack = await miAfc();
  examplePolicy = loadCompanyPolicyYaml(
    await readFile('company-policies/example-mi-afc-operator.yaml', 'utf8'),
    pack,
  );
});

const plainHome: Subject = { id: 'home-1', kind: 'home', attributes: { specially_certified: false } };
const certifiedHome: Subject = { id: 'home-2', kind: 'home', attributes: { specially_certified: true } };

/** A direct care worker hired Jan 5, working on their own since Jan 12. */
function directCareWorker(extra: Partial<EvaluationInput> = {}): EvaluationInput {
  return {
    subject: { id: 'person-1', kind: 'person', attributes: { roles: ['direct_care_staff'] } },
    related: [{ link_type: 'works_at', subject: plainHome }],
    events: [
      { event_type: 'hire', occurred_on: '2026-01-05' },
      { event_type: 'start_independent_work', occurred_on: '2026-01-12' },
    ],
    credentials: [],
    as_of: TODAY,
    ...extra,
  };
}

describe('Michigan AFC: a direct care worker', () => {
  it('reads CPR and first aid end dates from the cards', () => {
    const report = evaluate(pack, directCareWorker({
      credentials: [
        credential('mi-afc.dcs.cpr', { issued_on: '2025-06-30', expires_on: '2027-06-30' }),
        credential('mi-afc.dcs.first_aid', { issued_on: '2024-12-31', expires_on: '2026-12-31' }),
      ],
    }));
    expect(resultFor(report, 'mi-afc.dcs.cpr').status).toBe('met');
    const firstAid = resultFor(report, 'mi-afc.dcs.first_aid');
    expect(firstAid.status).toBe('expiring_soon'); // 16 days left, inside the 30-day tier
    expect(firstAid.days_until_expiry).toBe(16);
  });

  it('asks a person to decide when a CPR card shows no end date and there is no company policy', () => {
    // No state or county period is in the pack yet, so the engine will not guess.
    const report = evaluate(pack, directCareWorker({
      credentials: [credential('mi-afc.dcs.cpr', { issued_on: '2025-03-01' })],
    }));
    expect(resultFor(report, 'mi-afc.dcs.cpr').status).toBe('needs_review');
  });

  it("uses the company's own 2-year policy, with a warning, when the card shows no end date", () => {
    const report = evaluate(pack, directCareWorker({
      credentials: [credential('mi-afc.dcs.cpr', { issued_on: '2025-03-01' })],
    }), examplePolicy);
    const cpr = resultFor(report, 'mi-afc.dcs.cpr');
    expect(cpr.valid_until).toBe('2027-03-01');
    expect(cpr.status).toBe('met');
    expect(cpr.warnings.join()).toMatch(/comes from your company policy/);
  });

  it('lets the date on the card beat the company policy', () => {
    const report = evaluate(pack, directCareWorker({
      credentials: [credential('mi-afc.dcs.cpr', { issued_on: '2025-03-01', expires_on: '2026-03-31' })],
    }), examplePolicy);
    const cpr = resultFor(report, 'mi-afc.dcs.cpr');
    expect(cpr.status).toBe('expired');
    expect(cpr.warnings.join()).not.toMatch(/company policy/);
  });

  it('flags one-time trainings that are overdue', () => {
    const report = evaluate(pack, directCareWorker());
    const reporting = resultFor(report, 'mi-afc.dcs.reporting');
    expect(reporting.status).toBe('missing');
    expect(reporting.due_on).toBe('2026-01-12'); // the day they started working alone
  });

  it('accepts a staff-file training record as proof', () => {
    const report = evaluate(pack, directCareWorker({
      credentials: [credential('mi-afc.dcs.reporting', { issued_on: '2026-01-09', source_id: 'staff_file' })],
    }));
    expect(resultFor(report, 'mi-afc.dcs.reporting').status).toBe('met');
  });

  it('works out due dates from the hire date', () => {
    const report = evaluate(pack, directCareWorker());
    const statement = resultFor(report, 'mi-afc.all.health_statement');
    expect(statement.due_on).toBe('2026-02-04'); // 30 days after hire
    expect(statement.status).toBe('missing');
    const review = resultFor(report, 'mi-afc.all.annual_health_review');
    expect(review.due_on).toBe('2027-01-05'); // a year after hire
    expect(review.status).toBe('upcoming');
  });

  it('counts emergency instruction only for the calendar quarter it was given in', () => {
    const thisQuarter = evaluate(pack, directCareWorker({
      credentials: [credential('mi-afc.all.emergency_instruction', { issued_on: '2026-10-20', source_id: 'staff_file' })],
    }));
    expect(resultFor(thisQuarter, 'mi-afc.all.emergency_instruction').valid_until).toBe('2026-12-31');

    const lastQuarter = evaluate(pack, directCareWorker({
      credentials: [credential('mi-afc.all.emergency_instruction', { issued_on: '2026-09-15', source_id: 'staff_file' })],
    }));
    expect(resultFor(lastQuarter, 'mi-afc.all.emergency_instruction').status).toBe('expired');
  });

  it('does not apply medication, administrator or special-certification rules', () => {
    const report = evaluate(pack, directCareWorker());
    for (const id of ['mi-afc.med.administration', 'mi-afc.admin.new_provider', 'mi-afc.scs.intro_role']) {
      expect(resultFor(report, id).status, id).toBe('not_applicable');
    }
  });

  it('keeps an unknown renewal rule visible as a warning', () => {
    const report = evaluate(pack, directCareWorker({
      credentials: [credential('mi-afc.all.background_check', { issued_on: '2026-01-02', source_id: 'mi_workforce_background_check', verification_level: 4 })],
    }));
    const check = resultFor(report, 'mi-afc.all.background_check');
    expect(check.status).toBe('met');
    expect(check.verification_level).toBe(4);
    expect(check.warnings.join()).toMatch(/renewal rule .* not known/);
  });

  it('does not call an unreviewed upload "met"', () => {
    const report = evaluate(pack, directCareWorker({
      credentials: [credential('mi-afc.dcs.cpr', { expires_on: '2028-01-01', review_status: 'pending' })],
    }));
    expect(resultFor(report, 'mi-afc.dcs.cpr').status).toBe('needs_review');
  });
});

describe('Michigan AFC: conditions that look across links and events', () => {
  it('applies special-certification training to staff at a certified home', () => {
    const report = evaluate(pack, directCareWorker({ related: [{ link_type: 'works_at', subject: certifiedHome }] }));
    expect(resultFor(report, 'mi-afc.scs.intro_role').status).toBe('missing');
    expect(resultFor(report, 'mi-afc.scs.special_needs').status).toBe('missing');
  });

  it('does not apply it to a transportation driver at a certified home', () => {
    const report = evaluate(pack, {
      subject: { id: 'person-3', kind: 'person', attributes: { roles: ['transportation_driver'] } },
      related: [{ link_type: 'works_at', subject: certifiedHome }],
      events: [{ event_type: 'hire', occurred_on: '2026-01-05' }],
      as_of: TODAY,
    });
    expect(resultFor(report, 'mi-afc.scs.intro_role').status).toBe('not_applicable');
    expect(resultFor(report, 'mi-afc.dcs.cpr').status).toBe('not_applicable');
  });

  it('applies it if ANY of the homes the person works at is certified', () => {
    const report = evaluate(pack, directCareWorker({
      related: [
        { link_type: 'works_at', subject: plainHome },
        { link_type: 'works_at', subject: certifiedHome },
      ],
    }));
    expect(resultFor(report, 'mi-afc.scs.intro_role').status).not.toBe('not_applicable');
  });

  it('shows trainings as upcoming before the person starts working alone', () => {
    const report = evaluate(pack, directCareWorker({ events: [{ event_type: 'hire', occurred_on: '2026-12-10' }] }));
    const cpr = resultFor(report, 'mi-afc.dcs.cpr');
    expect(cpr.status).toBe('upcoming');
    expect(cpr.reasons.join()).toMatch(/start_independent_work/);
  });

  it('reports the 16-hour administrator training as not evaluated yet', () => {
    const report = evaluate(pack, {
      subject: { id: 'person-2', kind: 'person', attributes: { roles: ['licensee_or_administrator'] } },
      events: [{ event_type: 'become_licensee_or_administrator', occurred_on: '2026-03-01' }],
      as_of: TODAY,
    });
    expect(resultFor(report, 'mi-afc.admin.annual_training').status).toBe('not_evaluated');
    const newProvider = resultFor(report, 'mi-afc.admin.new_provider');
    expect(newProvider.due_on).toBe('2026-09-01'); // within 6 months
    expect(newProvider.status).toBe('missing');
  });
});

describe('Michigan AFC: a transportation driver', () => {
  const driver = (credentials: EvaluationInput['credentials']): EvaluationInput => ({
    subject: { id: 'person-4', kind: 'person', attributes: { roles: ['transportation_driver'] } },
    events: [{ event_type: 'hire', occurred_on: '2026-01-05' }],
    credentials,
    as_of: TODAY,
  });

  it('needs a driver\'s license, read from the card date', () => {
    const report = evaluate(pack, driver([credential('mi-afc.driver.license', { expires_on: '2029-04-30' })]));
    const license = resultFor(report, 'mi-afc.driver.license');
    expect(license.status).toBe('met');
    expect(license.valid_until).toBe('2029-04-30');
  });

  it('asks a person to check a license with no end date, rather than guess', () => {
    const report = evaluate(pack, driver([credential('mi-afc.driver.license', { issued_on: '2025-04-30' })]));
    expect(resultFor(report, 'mi-afc.driver.license').status).toBe('needs_review');
  });

  it('does not ask direct care staff for a driver\'s license', () => {
    const report = evaluate(pack, directCareWorker());
    expect(resultFor(report, 'mi-afc.driver.license').status).toBe('not_applicable');
  });
});

describe('Michigan AFC: a home', () => {
  const home = (credentials: EvaluationInput['credentials']): EvaluationInput => ({
    subject: plainHome,
    events: [{ event_type: 'start_operating', occurred_on: '2025-01-01' }],
    credentials,
    as_of: TODAY,
  });

  it('only evaluates home requirements for a home', () => {
    const report = evaluate(pack, home([]));
    expect(report.results.every((r) => r.requirement_id.startsWith('mi-afc.home.'))).toBe(true);
  });

  it('flags the drill bundle when one shift has no drill this quarter', () => {
    const report = evaluate(pack, home([
      credential('mi-afc.home.drill_day', { issued_on: '2026-10-07', source_id: 'staff_file' }),
      credential('mi-afc.home.drill_evening', { issued_on: '2026-11-12', source_id: 'staff_file' }),
    ]));
    expect(resultFor(report, 'mi-afc.home.drill_night').status).toBe('missing');
    const drills = resultFor(report, 'mi-afc.home.drills');
    expect(drills.status).toBe('missing');
    expect(drills.reasons.join()).toMatch(/drill_night is missing/);
  });

  it('marks the drill bundle good through the quarter when all three shifts are done', () => {
    const report = evaluate(pack, home([
      credential('mi-afc.home.drill_day', { issued_on: '2026-10-07', source_id: 'staff_file' }),
      credential('mi-afc.home.drill_evening', { issued_on: '2026-11-12', source_id: 'staff_file' }),
      credential('mi-afc.home.drill_night', { issued_on: '2026-12-01', source_id: 'staff_file' }),
    ]));
    const drills = resultFor(report, 'mi-afc.home.drills');
    expect(drills.status).toBe('expiring_soon'); // quarter ends Dec 31, 16 days away
    expect(drills.valid_until).toBe('2026-12-31');
  });

  // The owner's report, Dec 15 2026: a day-shift drill done May 1, 2026 was
  // recorded with "ends Apr 30, 2027" typed in, and still showed expired.
  // That is correct under R 400.619(8) (a drill counts only for its own
  // quarter), so the engine must keep it expired AND say why in plain words.
  it('keeps a last-quarter drill expired even with a later end date typed in, and explains why', () => {
    const report = evaluate(pack, home([
      credential('mi-afc.home.drill_day', { issued_on: '2026-05-01', expires_on: '2027-04-30', source_id: 'staff_file' }),
    ]));
    const day = resultFor(report, 'mi-afc.home.drill_day');
    expect(day.status).toBe('expired');
    expect(day.valid_until).toBe('2026-06-30'); // end of the quarter it was done in, not the typed date
    expect(day.reasons.join(' ')).toMatch(/only for the calendar quarter it was done in \(done 2026-05-01\)/);
    expect(day.reasons.join(' ')).toMatch(/end date typed on the record is not used/);
  });

  it("uses the state's one-year term when a license shows no date", () => {
    const report = evaluate(pack, home([credential('mi-afc.home.license', { issued_on: '2026-03-01' })]));
    expect(resultFor(report, 'mi-afc.home.license').valid_until).toBe('2027-03-01');
  });

  it('caps a license confirmed only by upload below level 4', () => {
    const report = evaluate(pack, home([
      credential('mi-afc.home.license', { expires_on: '2027-05-31', verification_level: 4 }),
    ]));
    const license = resultFor(report, 'mi-afc.home.license');
    expect(license.status).toBe('met');
    expect(license.verification_level).toBe(3);
    expect(license.warnings.join()).toMatch(/can only reach level 3/);
  });
});
