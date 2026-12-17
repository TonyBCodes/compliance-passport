/**
 * subject-zone.test.ts — checks effectiveTimeZone (src/engine/subject-zone.ts):
 * a staff member's day and reminder time follow the home they work at,
 * because the Michigan pack marks the works_at link with
 * time_zone_from_target. Nothing about homes is written in the code; these
 * tests use the real pack plus a made-up pack to prove it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { effectiveTimeZone, type LoadedPack, type ZoneSubject } from '../src/engine/index.js';
import { loadRulePack } from '../src/engine/index.js';
import { miAfc } from './helpers.js';
import { miniPack } from './fixtures/mini-pack.js';
import { stringify } from 'yaml';

let pack: LoadedPack;
beforeAll(async () => {
  pack = await miAfc();
});

const detroitHome: ZoneSubject = { id: 'h-1', kind: 'home', time_zone: 'America/Detroit' };
const upHome: ZoneSubject = { id: 'h-2', kind: 'home', time_zone: 'America/Menominee' };
const upHome2: ZoneSubject = { id: 'h-3', kind: 'home', time_zone: 'America/Menominee' };
const jane: ZoneSubject = { id: 'p-1', kind: 'person', time_zone: 'America/Detroit' };
const byId = new Map([detroitHome, upHome, upHome2, jane].map((s) => [s.id, s]));
const worksAt = (home: string) => ({ from_subject_id: 'p-1', to_subject_id: home, link_type: 'works_at' });

describe('which time zone a record follows', () => {
  it('the Michigan pack says staff keep the clock of the home they work at', () => {
    expect(pack.pack.link_types.works_at?.time_zone_from_target).toBe(true);
  });

  it('a person at a Central-time home in the Upper Peninsula follows Central time', () => {
    expect(effectiveTimeZone(pack, jane, [worksAt('h-2')], byId)).toBe('America/Menominee');
  });

  it('a person with no home link keeps their own saved zone', () => {
    expect(effectiveTimeZone(pack, jane, [], byId)).toBe('America/Detroit');
  });

  it('a home keeps its own zone (links FROM other records do not change it)', () => {
    expect(effectiveTimeZone(pack, upHome, [worksAt('h-2')], byId)).toBe('America/Menominee');
  });

  it('at homes in two zones: the zone most homes share wins; on a tie, the record\'s own zone', () => {
    expect(effectiveTimeZone(pack, jane, [worksAt('h-1'), worksAt('h-2'), worksAt('h-3')], byId)).toBe('America/Menominee');
    expect(effectiveTimeZone(pack, jane, [worksAt('h-1'), worksAt('h-2')], byId)).toBe('America/Detroit');
    const westJane = { ...jane, time_zone: 'America/Los_Angeles' };
    // A tie where the record's own zone is not one of them: alphabetical, so it never flips.
    expect(effectiveTimeZone(pack, westJane, [worksAt('h-2'), worksAt('h-1')], byId)).toBe('America/Detroit');
  });

  it('ignores links whose type does not carry a clock (decided by the pack, not the code)', () => {
    const data = miniPack();
    const plain = loadRulePack(stringify(data));
    const firstLink = Object.keys(plain.pack.link_types)[0]!;
    const def = plain.pack.link_types[firstLink]!;
    const from: ZoneSubject = { id: 'a', kind: def.from, time_zone: 'America/New_York' };
    const to: ZoneSubject = { id: 'b', kind: def.to, time_zone: 'America/Chicago' };
    const map = new Map([from, to].map((s) => [s.id, s]));
    const link = { from_subject_id: 'a', to_subject_id: 'b', link_type: firstLink };
    expect(effectiveTimeZone(plain, from, [link], map)).toBe('America/New_York');

    data.link_types[firstLink].time_zone_from_target = true;
    expect(effectiveTimeZone(loadRulePack(stringify(data)), from, [link], map)).toBe('America/Chicago');
  });
});
