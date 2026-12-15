/**
 * evaluator-features.test.ts — checks each engine feature on its own, using
 * the tiny made-up "widget makers" pack (tests/fixtures/mini-pack.ts). Each
 * test changes one thing so a failure points at one feature.
 */
import { describe, expect, it } from 'vitest';
import { evaluate, loadCompanyPolicy, loadRulePack, RulePackError, type EvaluationInput } from '../src/engine/index.js';
import { miniPack, toYaml } from './fixtures/mini-pack.js';
import { credential, resultFor } from './helpers.js';

const TODAY = '2026-12-15';

/** Loads the mini pack after letting a test change it. */
function packWith(change: (p: any) => void = () => {}) {
  const data = miniPack();
  change(data);
  return loadRulePack(toYaml(data));
}

/** A welder hired Jan 5, with whatever credentials a test gives. */
function maker(extra: Partial<EvaluationInput> = {}): EvaluationInput {
  return {
    subject: { id: 'm1', kind: 'maker', attributes: { roles: ['welder'], years_experience: 3, licensed_since: '2020-05-01' } },
    events: [{ event_type: 'hire', occurred_on: '2026-01-05' }],
    as_of: TODAY,
    ...extra,
  };
}
const upload = (type: string, fields = {}) => credential(type, { source_id: 'upload', ...fields });

describe('change 1: conditions', () => {
  const withCondition = (applies_if: unknown) => packWith((p) => (p.requirements[0].applies_if = applies_if));
  const status = (applies_if: unknown, input = maker()) => resultFor(evaluate(withCondition(applies_if), input), 'w.safety').status;

  it('supports equals, in, numbers and dates', () => {
    expect(status({ fact: 'subject.roles', equals: 'welder' })).not.toBe('not_applicable');
    expect(status({ fact: 'subject.roles', equals: 'painter' })).toBe('not_applicable');
    expect(status({ fact: 'subject.roles', in: ['painter', 'welder'] })).not.toBe('not_applicable');
    expect(status({ fact: 'subject.years_experience', gte: 3 })).not.toBe('not_applicable');
    expect(status({ fact: 'subject.years_experience', gt: 3 })).toBe('not_applicable');
    expect(status({ fact: 'subject.licensed_since', before: '2021-01-01' })).not.toBe('not_applicable');
    expect(status({ fact: 'subject.licensed_since', on_or_after: '2021-01-01' })).toBe('not_applicable');
  });

  it('supports all, any, not and exists', () => {
    expect(status({ all: [{ fact: 'subject.roles', equals: 'welder' }, { fact: 'subject.years_experience', lt: 2 }] })).toBe('not_applicable');
    expect(status({ any: [{ fact: 'subject.roles', equals: 'painter' }, { fact: 'subject.years_experience', lt: 5 }] })).not.toBe('not_applicable');
    expect(status({ not: { fact: 'subject.roles', equals: 'welder' } })).toBe('not_applicable');
    expect(status({ fact: 'event.application', exists: true })).toBe('not_applicable');
    expect(status({ fact: 'event.hire', exists: true })).not.toBe('not_applicable');
  });

  it('can test an attribute of a linked subject', () => {
    const cond = { fact: 'related.works_at.hazardous', equals: true };
    const hazardousShop = { link_type: 'works_at', subject: { id: 's1', kind: 'shop', attributes: { hazardous: true } } };
    expect(status(cond, maker({ related: [hazardousShop] }))).not.toBe('not_applicable');
    expect(status(cond, maker({ related: [] }))).toBe('not_applicable');
  });

  it('treats missing data as "does not pass", never as a crash', () => {
    expect(status({ fact: 'subject.years_experience', gt: 1 }, maker({ subject: { id: 'm2', kind: 'maker', attributes: {} } }))).toBe('not_applicable');
  });
});

describe('change 2: links between rules and credentials', () => {
  it('accepts a reciprocal credential type ("satisfies")', () => {
    const pack = packWith((p) => (p.requirements[0].also_satisfied_by = ['other-state.safety']));
    const report = evaluate(pack, maker({ credentials: [upload('other-state.safety', { issued_on: '2026-06-01' })] }));
    expect(resultFor(report, 'w.safety').status).toBe('met');
  });

  it('does not let "blocked" hide a worse status', () => {
    const pack = packWith((p) => {
      p.requirements.push({ ...p.requirements[0], id: 'w.permit', depends_on: ['w.safety'] });
    });
    // Safety is missing; the permit expired last year.
    const report = evaluate(pack, maker({ credentials: [upload('w.permit', { issued_on: '2025-01-01' })] }));
    const permit = resultFor(report, 'w.permit');
    expect(permit.status).toBe('expired');
    expect(permit.reasons.join()).toMatch(/also depends on/);
  });
});

describe('change 3: event-relative dates', () => {
  it('supports a due date before an event', () => {
    const pack = packWith((p) => (p.requirements[0].due = { event: 'application', minus: { days: 10 } }));
    const report = evaluate(pack, maker({ events: [{ event_type: 'application', occurred_on: '2027-01-20' }] }));
    const r = resultFor(report, 'w.safety');
    expect(r.due_on).toBe('2027-01-10');
    expect(r.status).toBe('upcoming');
  });

  it('uses the most recent event when one happened more than once', () => {
    const pack = packWith((p) => (p.requirements[0].fresh_for = { event: 'application', within: { days: 30 } }));
    const report = evaluate(pack, maker({
      events: [
        { event_type: 'hire', occurred_on: '2026-01-05' },
        { event_type: 'application', occurred_on: '2025-01-10' },
        { event_type: 'application', occurred_on: '2026-12-01' },
      ],
      credentials: [upload('w.safety', { issued_on: '2026-11-15' })],
    }));
    expect(resultFor(report, 'w.safety').status).toBe('met');
  });
});

describe('change 4: evidence sources and verification levels', () => {
  it('ignores proof from a source the rule does not accept', () => {
    const pack = packWith((p) => (p.requirements[0].evidence.sources = ['registry']));
    const report = evaluate(pack, maker({ credentials: [upload('w.safety', { issued_on: '2026-06-01' })] }));
    const r = resultFor(report, 'w.safety');
    expect(r.status).toBe('missing');
    expect(r.warnings.join()).toMatch(/does not accept/);
  });

  it('ignores proof below the minimum level', () => {
    const pack = packWith((p) => (p.requirements[0].evidence.min_verification_level = 4));
    const report = evaluate(pack, maker({ credentials: [upload('w.safety', { issued_on: '2026-06-01', verification_level: 4 })] }));
    // Claimed level 4, but an upload is capped at 3, which is below the minimum.
    expect(resultFor(report, 'w.safety').status).toBe('missing');

    const confirmed = evaluate(pack, maker({ credentials: [credential('w.safety', { source_id: 'registry', issued_on: '2026-06-01', verification_level: 4 })] }));
    expect(resultFor(confirmed, 'w.safety').status).toBe('met');
  });
});

describe('choosing among several credentials', () => {
  it('ignores rejected and replaced records, and picks the one that lasts longest', () => {
    const pack = packWith();
    const report = evaluate(pack, maker({
      credentials: [
        upload('w.safety', { id: 'old', issued_on: '2026-02-01' }),
        upload('w.safety', { id: 'newest', issued_on: '2026-09-01' }),
        upload('w.safety', { id: 'rejected', issued_on: '2026-12-01', review_status: 'rejected' }),
        upload('w.safety', { id: 'replaced', issued_on: '2026-11-01', replaced_by: 'x' }),
      ],
    }));
    const r = resultFor(report, 'w.safety');
    expect(r.credential_id).toBe('newest');
    expect(r.valid_until).toBe('2027-09-01');
  });

  it('asks a person to decide when a card has no end date and the rule has no fallback', () => {
    const pack = packWith((p) => (p.requirements[0].validity = { kind: 'document_expiry' }));
    const report = evaluate(pack, maker({ credentials: [upload('w.safety', { issued_on: '2026-06-01' })] }));
    expect(resultFor(report, 'w.safety').status).toBe('needs_review');
  });

  it('gives the same answer every time for the same facts', () => {
    const pack = packWith();
    const input = maker({ credentials: [upload('w.safety', { id: 'c1', issued_on: '2026-06-01' })] });
    expect(evaluate(pack, input)).toEqual(evaluate(pack, input));
  });
});

describe('company policy: a company\'s own choices, kept out of the rule pack', () => {
  const docPack = () => packWith((p) => (p.requirements[0].validity = { kind: 'document_expiry' }));

  it("a state or county fallback in the pack beats the company's", () => {
    const pack = packWith((p) => (p.requirements[0].validity = { kind: 'document_expiry', fallback: { years: 1 } }));
    const policy = loadCompanyPolicy({ pack_id: 'test-widgets', fallbacks: { 'w.safety': { years: 5 } } }, pack);
    const r = resultFor(evaluate(pack, maker({ credentials: [upload('w.safety', { issued_on: '2026-06-01' })] }), policy), 'w.safety');
    expect(r.valid_until).toBe('2027-06-01');
    expect(r.warnings.join()).not.toMatch(/company policy/);
  });

  it('refuses a policy for another pack, an unknown requirement, or a rule with no document date', () => {
    const pack = docPack();
    const problems = (raw: unknown) => {
      try {
        loadCompanyPolicy(raw, pack);
        return '';
      } catch (err) {
        return (err as RulePackError).problems.join('\n');
      }
    };
    expect(problems({ pack_id: 'other-pack', fallbacks: {} })).toMatch(/not "test-widgets"/);
    expect(problems({ pack_id: 'test-widgets', fallbacks: { 'w.safty': { years: 1 } } })).toMatch(/unknown requirement/);
    const oneTime = packWith((p) => (p.requirements[0].validity = { kind: 'one_time' }));
    expect(() => loadCompanyPolicy({ pack_id: 'test-widgets', fallbacks: { 'w.safety': { years: 1 } } }, oneTime)).toThrow(/has no effect/);
    expect(problems({ pack_id: 'test-widgets', fallbacks: {}, extra: 1 })).toMatch(/extra/);
  });
});
