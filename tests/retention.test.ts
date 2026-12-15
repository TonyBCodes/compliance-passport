/**
 * retention.test.ts — checks how long approved originals are kept, as set
 * by the rule pack (src/engine/rule-pack/retention.ts), and that the
 * loader catches mistakes in the document_retention settings.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_RETENTION, documentRetentionFor, loadRulePack, RulePackError, retainUntil } from '../src/engine/index.js';
import { miniPack, toYaml } from './fixtures/mini-pack.js';
import { miAfc } from './helpers.js';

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

describe('which retention rule applies', () => {
  it('Michigan AFC: staff records are kept until 2 years after employment ends', async () => {
    const rule = documentRetentionFor(await miAfc(), 'person', 'mi-afc.dcs.cpr');
    expect(rule).toMatchObject({ keep: true, period: { years: 2 }, counted_from: { event: 'employment_end' } });
  });

  it("Michigan AFC: a driver's license or background check is never kept", async () => {
    const pack = await miAfc();
    expect(documentRetentionFor(pack, 'person', 'mi-afc.driver.license').keep).toBe(false);
    expect(documentRetentionFor(pack, 'person', 'mi-afc.all.background_check').keep).toBe(false);
  });

  it('a pack that says nothing means the original is not kept', () => {
    const loaded = loadRulePack(toYaml(miniPack()));
    expect(documentRetentionFor(loaded, 'maker', 'w.safety')).toEqual(DEFAULT_RETENTION);
    expect(documentRetentionFor(loaded, 'maker', 'unknown.type')).toEqual(DEFAULT_RETENTION);
  });

  it('the strictest rule wins when one card satisfies two requirements', () => {
    const p = miniPack();
    p.document_retention = { maker: { keep: true, period: { years: 3 }, counted_from: 'document_date', citation: 'Test rule 9' } };
    p.requirements.push({
      id: 'w.id_check',
      name: 'ID check',
      subject_kind: 'maker',
      due: { event: 'hire' },
      validity: { kind: 'one_time' },
      evidence: { description: 'ID', sources: ['upload'] },
      also_satisfied_by: ['w.safety'],
      document_retention: { keep: false, reason: 'IDs are never kept.' },
      citation: 'Test rule 2',
    });
    const loaded = loadRulePack(toYaml(p));
    expect(documentRetentionFor(loaded, 'maker', 'w.safety')).toMatchObject({ keep: false, reason: 'IDs are never kept.' });
  });
});

describe('the last day to keep an original', () => {
  const keep2 = { keep: true as const, period: { years: 2 }, counted_from: 'document_date' as const, citation: 'x' };
  const afterEvent = { ...keep2, counted_from: { event: 'employment_end' } };

  it('counts from the document date, or the approval day if there is none', () => {
    expect(retainUntil(keep2, { issued_on: '2026-11-02', approved_on: '2026-12-15', event_on: null })).toBe('2028-11-02');
    expect(retainUntil(keep2, { issued_on: null, approved_on: '2026-12-15', event_on: null })).toBe('2028-12-15');
  });

  it('waits for the event, then counts from it', () => {
    expect(retainUntil(afterEvent, { issued_on: '2026-11-02', approved_on: '2026-12-15', event_on: null })).toBeNull();
    expect(retainUntil(afterEvent, { issued_on: '2026-11-02', approved_on: '2026-12-15', event_on: '2027-03-31' })).toBe('2029-03-31');
  });

  it('a "do not keep" rule means today', () => {
    expect(retainUntil(DEFAULT_RETENTION, { issued_on: '2026-11-02', approved_on: '2026-12-15', event_on: null })).toBe('2026-12-15');
  });
});

describe('catching retention mistakes in a pack', () => {
  it('refuses an unknown subject kind or event', () => {
    const p = miniPack();
    p.document_retention = { robot: { keep: false, reason: 'x' } };
    expect(problemsWith(p).join()).toMatch(/unknown subject kind "robot"/);

    const q = miniPack();
    q.document_retention = { maker: { keep: true, period: { years: 2 }, counted_from: { event: 'retirement' }, citation: 'x' } };
    expect(problemsWith(q).join()).toMatch(/retirement/);
  });

  it('needs a citation to keep, and a reason not to', () => {
    const p = miniPack();
    p.requirements[0].document_retention = { keep: true, period: { years: 2 }, counted_from: 'document_date' };
    expect(problemsWith(p).join()).toMatch(/citation/);
    const q = miniPack();
    q.requirements[0].document_retention = { keep: false };
    expect(problemsWith(q).join()).toMatch(/reason/);
  });
});
