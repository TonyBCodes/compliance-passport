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

// Where each home is (owner's ask, Dec 16, 2026): address fields on homes,
// and the county choosing the home's time zone. All declared in the pack
// (house rule 3), so these tests check the pack and the format, not code
// written for Michigan.
describe('home location fields and time_zone_by_value', () => {
  it('Michigan AFC asks for street address, city, county and ZIP code (phone optional)', async () => {
    const home = (await miAfc()).pack.subject_kinds.home!.attributes;
    expect(home.street_address?.required).toBe(true);
    expect(home.city?.required).toBe(true);
    expect(home.county?.required).toBe(true);
    expect(home.zip_code?.required).toBe(true);
    expect(home.phone?.required).toBe(false);
    expect(home.zip_code?.label).toBe('ZIP code');
    // City and county show in the Homes list's one-line details.
    expect(home.city?.summary).toBe(true);
    expect(home.county?.summary).toBe(true);
    expect(home.street_address?.summary).toBe(false);
  });

  it('lists all 83 Michigan counties, each once', async () => {
    const counties = (await miAfc()).pack.subject_kinds.home!.attributes.county!.values!;
    expect(counties.length).toBe(83);
    expect(new Set(counties).size).toBe(83);
    expect(counties).toContain('St. Clair');
    expect(counties).toContain('Wayne');
  });

  it('puts the four Wisconsin-border counties on Central time, and no others', async () => {
    const zones = (await miAfc()).pack.subject_kinds.home!.attributes.county!.time_zone_by_value!;
    expect(zones).toEqual({
      Dickinson: 'America/Menominee',
      Gogebic: 'America/Menominee',
      Iron: 'America/Menominee',
      Menominee: 'America/Menominee',
    });
  });

  it('rejects time_zone_by_value on an attribute that is not a choice', () => {
    const data = miniPack();
    data.subject_kinds.shop.attributes.hazardous.time_zone_by_value = { yes: 'America/Chicago' };
    expect(problemsWith(data).join(' ')).toMatch(/only works on a "choice" attribute/);
  });

  it('rejects an answer that is not one of the choice values', () => {
    const data = miniPack();
    data.subject_kinds.shop.attributes.region = {
      type: 'choice',
      description: 'test',
      values: ['north', 'south'],
      time_zone_by_value: { west: 'America/Chicago' },
    };
    expect(problemsWith(data).join(' ')).toMatch(/names "west", which is not one of the attribute's values/);
  });

  it('rejects a time zone that does not exist', () => {
    const data = miniPack();
    data.subject_kinds.shop.attributes.region = {
      type: 'choice',
      description: 'test',
      values: ['north'],
      time_zone_by_value: { north: 'America/Atlantis' },
    };
    expect(problemsWith(data).join(' ')).toMatch(/unknown time zone "America\/Atlantis"/);
  });

  it('rejects an unknown key such as a misspelled "sumary"', () => {
    const data = miniPack();
    data.subject_kinds.shop.attributes.hazardous.sumary = true;
    expect(problemsWith(data).length).toBeGreaterThan(0);
  });
});

// License details and "no duplicates" rules (owner's choice, Dec 16, 2026).
describe('license details and unique_by', () => {
  it('Michigan AFC homes have a LARA license number (optional), license type (required) and capacity', async () => {
    const home = (await miAfc()).pack.subject_kinds.home!.attributes;
    expect(home.facility_license_number?.required).toBe(false);
    expect(home.license_type?.required).toBe(true);
    expect(home.license_type?.values).toEqual([
      'Family home (1-6)',
      'Small group (1-6)',
      'Medium group (7-12)',
      'Large group (13-20)',
      'Congregate (21+)',
    ]);
    expect(home.licensed_capacity?.type).toBe('number');
    // The database refuses a field called just "license_number" (house rule 5 guard).
    expect(home.license_number).toBeUndefined();
  });

  it('Michigan AFC: one home per address in a company, one home per license number anywhere', async () => {
    const rules = (await miAfc()).pack.subject_kinds.home!.unique_by;
    expect(rules.map((r) => [r.id, r.attributes, r.across, r.normalize])).toEqual([
      ['address', ['street_address', 'zip_code'], 'company', 'address'],
      ['facility_license', ['facility_license_number'], 'all_companies', 'code'],
    ]);
  });

  it('defaults to no rules and "text" tidying', async () => {
    expect((await miAfc()).pack.subject_kinds.person!.unique_by).toEqual([]);
    const data = miniPack();
    data.subject_kinds.shop.unique_by = [{ id: 'name', description: 'd', attributes: ['hazardous'], across: 'company', message: 'm' }];
    const loaded = loadRulePack(toYaml(data));
    expect(loaded.pack.subject_kinds.shop!.unique_by[0]!.normalize).toBe('text');
  });

  it('rejects a rule naming an attribute the kind does not have', () => {
    const data = miniPack();
    data.subject_kinds.shop.unique_by = [{ id: 'addr', description: 'd', attributes: ['street'], across: 'company', message: 'm' }];
    expect(problemsWith(data).join(' ')).toMatch(/unique_by "addr": names unknown attribute "street"/);
  });

  it('rejects two rules with the same id, and an unknown "across"', () => {
    const data = miniPack();
    const rule = { id: 'x', description: 'd', attributes: ['hazardous'], across: 'company', message: 'm' };
    data.subject_kinds.shop.unique_by = [rule, rule];
    expect(problemsWith(data).join(' ')).toMatch(/the id is used twice/);
    data.subject_kinds.shop.unique_by = [{ ...rule, across: 'planet' }];
    expect(problemsWith(data).length).toBeGreaterThan(0);
  });
});

// The owner as their own first staff member (owner's ask, Dec 16, 2026 ET):
// the pack says which answers to pre-tick for the person who runs the
// company. These check the Michigan pack's choice and that the loader
// refuses suggestions it could never use.
describe('suggested_for_owner', () => {
  it('Michigan AFC pre-ticks "licensee or administrator" for an owner who works in their homes', async () => {
    const roles = (await miAfc()).pack.subject_kinds.person!.attributes.roles!;
    expect(roles.suggested_for_owner).toEqual(['licensee_or_administrator']);
  });

  it('rejects suggested_for_owner on an attribute that is not a choice or list', () => {
    const data = miniPack();
    data.subject_kinds.shop.attributes.hazardous.suggested_for_owner = ['true'];
    expect(problemsWith(data).join(' ')).toMatch(/suggested_for_owner only works on a "choice" or "list" attribute/);
  });

  it('rejects a suggestion that is not one of the values', () => {
    const data = miniPack();
    data.subject_kinds.shop.attributes.jobs = {
      type: 'list',
      description: 'test',
      values: ['cook', 'driver'],
      suggested_for_owner: ['boss'],
    };
    expect(problemsWith(data).join(' ')).toMatch(/suggested_for_owner names "boss", which is not one of the attribute's values/);
  });

  it('rejects two suggestions on a choice, which takes one answer', () => {
    const data = miniPack();
    data.subject_kinds.shop.attributes.region = {
      type: 'choice',
      description: 'test',
      values: ['north', 'south'],
      suggested_for_owner: ['north', 'south'],
    };
    expect(problemsWith(data).join(' ')).toMatch(/can name only one answer/);
  });

  it('accepts one suggestion on a choice and several on a list', () => {
    const data = miniPack();
    data.subject_kinds.shop.attributes.region = { type: 'choice', description: 'test', values: ['north', 'south'], suggested_for_owner: ['north'] };
    data.subject_kinds.shop.attributes.jobs = { type: 'list', description: 'test', values: ['cook', 'driver'], suggested_for_owner: ['cook', 'driver'] };
    expect(problemsWith(data)).toEqual([]);
  });
});
