/**
 * loader.test.ts — checks that good packs load and that every kind of
 * mistake in a pack is caught with a clear message, instead of quietly
 * producing wrong statuses later.
 */
import { describe, expect, it } from 'vitest';
import { loadRulePack, RulePackError } from '../src/engine/index.js';
import { miniPack, toYaml } from './fixtures/mini-pack.js';
import { miAfc, phlFoodTruck } from './helpers.js';

/** Loads pack data and returns the list of problems (empty if it loaded). */
function problemsWith(data: unknown): string[] {
  try {
    loadRulePack(toYaml(data));
    return [];
  } catch (err) {
    if (err instanceof RulePackError) return err.problems;
    throw err;
  }
}

describe('loading the real packs', () => {
  it('loads Michigan AFC v0.3', async () => {
    const loaded = await miAfc();
    expect(loaded.pack.pack.id).toBe('us-mi-afc');
    expect(loaded.pack.requirements.length).toBe(29);
    expect(loaded.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('loads Philadelphia food truck v0.1', async () => {
    const loaded = await phlFoodTruck();
    expect(loaded.pack.pack.id).toBe('us-pa-phl-food-truck');
  });

  it('puts dependencies before the requirements that need them', async () => {
    const { evaluationOrder } = await phlFoodTruck();
    const pos = (id: string) => evaluationOrder.indexOf(id);
    expect(pos('phl.business.license_eligibility_report')).toBeLessThan(pos('phl.business.license_prerequisites'));
    expect(pos('phl.business.license_prerequisites')).toBeLessThan(pos('phl.business.retail_food_license'));
  });

  it('gives a different fingerprint when one character changes', () => {
    const a = loadRulePack(toYaml(miniPack()));
    const changed = miniPack();
    changed.requirements[0].name = 'Safety card!';
    const b = loadRulePack(toYaml(changed));
    expect(a.hash).not.toBe(b.hash);
  });
});

describe('catching mistakes in a pack', () => {
  it('the unchanged test pack has no problems', () => {
    expect(problemsWith(miniPack())).toEqual([]);
  });

  it('refuses unknown keys (typos are not ignored)', () => {
    const p = miniPack();
    p.requirements[0].applies_iff = { fact: 'subject.roles', equals: 'welder' };
    expect(problemsWith(p).join()).toMatch(/applies_iff/);
  });

  it('refuses a condition on an attribute nobody declared', () => {
    const p = miniPack();
    p.requirements[0].applies_if = { fact: 'subject.role', equals: 'welder' }; // missing "s"
    expect(problemsWith(p).join()).toMatch(/has no attribute "role"/);
  });

  it('refuses a value that is not in the declared list', () => {
    const p = miniPack();
    p.requirements[0].applies_if = { fact: 'subject.roles', equals: 'welderr' };
    expect(problemsWith(p).join()).toMatch(/not one of its declared values/);
  });

  it('refuses a test with two operators, or with the wrong type', () => {
    const p = miniPack();
    p.requirements[0].applies_if = { fact: 'subject.years_experience', gt: 1, lt: 5 };
    expect(problemsWith(p).join()).toMatch(/exactly one operator/);
    const q = miniPack();
    q.requirements[0].applies_if = { fact: 'subject.roles', gt: 1 };
    expect(problemsWith(q).join()).toMatch(/number comparisons need a number/);
  });

  it('refuses a link across a link type that starts elsewhere', () => {
    const p = miniPack();
    p.requirements.push({ ...p.requirements[0], id: 'w.shop', subject_kind: 'shop', due: { immediately: true }, applies_if: { fact: 'related.works_at.hazardous', equals: true } });
    expect(problemsWith(p).join()).toMatch(/starts from "maker", not "shop"/);
  });

  it('refuses unknown events, sources and requirements', () => {
    const p = miniPack();
    p.requirements[0].due = { event: 'hired' };
    p.requirements[0].evidence.sources = ['uplaod'];
    p.requirements[0].depends_on = ['w.nothing'];
    const problems = problemsWith(p).join('\n');
    expect(problems).toMatch(/unknown event "hired"/);
    expect(problems).toMatch(/unknown source "uplaod"/);
    expect(problems).toMatch(/unknown requirement "w.nothing"/);
  });

  it('refuses requirements that depend on each other in a loop', () => {
    const p = miniPack();
    p.requirements[0].depends_on = ['w.b'];
    p.requirements.push({ ...p.requirements[0], id: 'w.b', depends_on: ['w.safety'] });
    expect(problemsWith(p).join()).toMatch(/loop: w.safety -> w.b -> w.safety|loop: w.b -> w.safety -> w.b/);
  });

  it('refuses a level no source can reach', () => {
    const p = miniPack();
    p.requirements[0].evidence = { description: 'x', sources: ['upload'], min_verification_level: 4 };
    expect(problemsWith(p).join()).toMatch(/only reach level 3/);
  });

  it('refuses links across subject kinds (not supported until change 8)', () => {
    const p = miniPack();
    p.requirements.push({ id: 'w.shop.permit', name: 'Shop permit', subject_kind: 'shop', due: { immediately: true }, validity: { kind: 'one_time' }, evidence: { description: 'x', sources: ['upload'] }, citation: 'x', depends_on: ['w.safety'] });
    expect(problemsWith(p).join()).toMatch(/across subject kinds/);
  });

  it('refuses a "verified" pack that still has open gaps', () => {
    const p = miniPack();
    p.pack.status = 'verified';
    p.requirements[0].gaps = ['Not checked yet'];
    expect(problemsWith(p).join()).toMatch(/marked verified/);
  });

  it('refuses impossible dates and bad versions', () => {
    const p = miniPack();
    p.pack.last_reviewed = '2026-02-30';
    p.pack.version = 'v1';
    const problems = problemsWith(p).join('\n');
    expect(problems).toMatch(/real date/);
    expect(problems).toMatch(/version/);
  });

  it('refuses text that is not YAML', () => {
    expect(() => loadRulePack('pack: [unclosed')).toThrow(RulePackError);
  });
});

// "required" flags on attributes and link types: data-entry rules the pack
// declares (house rule 3), e.g. staff need a role and a home they work at.
describe('required answers', () => {
  it('Michigan AFC requires at least one role and at least one works_at home', async () => {
    const loaded = await miAfc();
    expect(loaded.pack.subject_kinds.person?.attributes.roles?.required).toBe(true);
    expect(loaded.pack.link_types.works_at?.required).toBe(true);
  });

  it('defaults to not required when a pack leaves it out', async () => {
    const loaded = await miAfc();
    expect(loaded.pack.subject_kinds.home?.attributes.specially_certified?.required).toBe(false);
  });

  it('rejects a "required" that is not true or false', () => {
    const data = miniPack();
    data.link_types.works_at.required = 'yes';
    expect(problemsWith(data).length).toBeGreaterThan(0);
  });
});
