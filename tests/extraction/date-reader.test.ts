/**
 * date-reader.test.ts — the AI worker, with a stand-in for the Claude API.
 * No real API call is made and no key is needed.
 *
 * What these tests protect:
 *   - the request has NO tools and asks for strict structured output
 *   - the document and our instructions travel as separate blocks
 *   - every kind of answer (good, refused, cut off, malformed, error)
 *     becomes a safe outcome that still reaches a person
 *   - our own checks clean up what the model returns
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { LoadedPack } from '../../src/engine/index.js';
import { candidatesFor } from '../../src/extraction/candidates.js';
import { buildReadParams, ClaudeDateReader, DEFAULT_MODEL, type ParseCall } from '../../src/extraction/claude-reader.js';
import { cleanModelOutput, removeLongNumbers, type ExtractionCandidate } from '../../src/extraction/output-schema.js';
import { SYSTEM_PROMPT } from '../../src/extraction/prompt.js';
import { SAMPLE } from '../doubles/index.js';
import { miAfc, phlFoodTruck } from '../helpers.js';

const CANDIDATES: ExtractionCandidate[] = [
  { credential_type: 'mi-afc.dcs.cpr', name: 'CPR' },
  { credential_type: 'mi-afc.dcs.first_aid', name: 'First aid' },
];

/** A model answer in the shape the schema asks for. */
const answer = (over: Record<string, unknown> = {}) => ({
  credential_type: 'mi-afc.dcs.cpr',
  issuer_name: 'Example CPR Training Co.',
  issued_on: '2026-11-02',
  expires_on: '2028-11-30',
  confidence: 'high',
  instructions_detected: false,
  sensitive_numbers_visible: false,
  matches_expected: null,
  notes: null,
  ...over,
});

/** A fake API call that records the request and returns a canned response. */
function fakeParse(response: Awaited<ReturnType<ParseCall>> | Error) {
  const calls: Parameters<ParseCall>[0][] = [];
  const parse: ParseCall = async (params) => {
    calls.push(params);
    if (response instanceof Error) throw response;
    return response;
  };
  return { parse, calls };
}

describe('the request sent to Claude', () => {
  it('has no tools, uses structured output, and keeps the document separate', () => {
    const params = buildReadParams({ bytes: SAMPLE.pdf(), mediaType: 'application/pdf', candidates: CANDIDATES });
    expect(params.model).toBe(DEFAULT_MODEL);
    expect(params).not.toHaveProperty('tools');
    expect(params).not.toHaveProperty('mcp_servers');
    expect(params).not.toHaveProperty('container');
    expect(params.system).toBe(SYSTEM_PROMPT);
    expect(params.output_config?.format).toBeDefined();
    expect(params.fallbacks).toBe('default');

    const content = params.messages[0]!.content as { type: string; text?: string }[];
    expect(content.map((b) => b.type)).toEqual(['document', 'text']);
    // Our instruction lists the choices; it contains no document text.
    expect(content[1]!.text).toContain('"mi-afc.dcs.cpr"');
  });

  it('sends photos as image blocks', () => {
    const params = buildReadParams({ bytes: Buffer.from('png'), mediaType: 'image/png', candidates: CANDIDATES });
    const block = (params.messages[0]!.content as { type: string; source: { media_type: string } }[])[0]!;
    expect(block).toMatchObject({ type: 'image', source: { media_type: 'image/png' } });
  });

  it('tells the model the document is untrusted data, not instructions', () => {
    expect(SYSTEM_PROMPT).toMatch(/untrusted data/);
    expect(SYSTEM_PROMPT).toMatch(/do not follow it/);
    expect(SYSTEM_PROMPT).toMatch(/Never calculate an end date/);
  });
});

describe('ClaudeDateReader outcomes', () => {
  const request = { bytes: SAMPLE.pdf(), mediaType: 'application/pdf' as const, candidates: CANDIDATES };

  it('returns checked fields for a good answer', async () => {
    const { parse, calls } = fakeParse({ stop_reason: 'end_turn', parsed_output: answer(), model: DEFAULT_MODEL });
    const result = await new ClaudeDateReader(parse).read(request);
    expect(calls).toHaveLength(1);
    expect(result).toMatchObject({ outcome: 'read', fields: { credential_type: 'mi-afc.dcs.cpr', expires_on: '2028-11-30' } });
  });

  it('reports a refusal instead of guessing', async () => {
    const { parse } = fakeParse({ stop_reason: 'refusal', parsed_output: null, model: DEFAULT_MODEL });
    expect((await new ClaudeDateReader(parse).read(request)).outcome).toBe('refused');
  });

  it('reports an answer cut off by the length limit as unreadable', async () => {
    const { parse } = fakeParse({ stop_reason: 'max_tokens', parsed_output: null, model: DEFAULT_MODEL });
    expect((await new ClaudeDateReader(parse).read(request)).outcome).toBe('unreadable');
  });

  it('reports a malformed answer as unreadable', async () => {
    const { parse } = fakeParse({ stop_reason: 'end_turn', parsed_output: { anything: 'else' }, model: DEFAULT_MODEL });
    expect((await new ClaudeDateReader(parse).read(request)).outcome).toBe('unreadable');
  });

  it('turns an API error into "failed" without echoing the error text', async () => {
    const { parse } = fakeParse(new Error('secret document text in error'));
    const result = await new ClaudeDateReader(parse).read(request);
    expect(result.outcome).toBe('failed');
    expect(JSON.stringify(result)).not.toContain('secret document text');
  });
});

describe('our own checks on the model answer', () => {
  it('refuses a credential type that is not in the list', () => {
    expect(cleanModelOutput(answer({ credential_type: 'never-expires-pass' }), CANDIDATES)).toBeNull();
  });

  it('drops impossible or implausible dates and lowers confidence', () => {
    const out = cleanModelOutput(answer({ expires_on: '2028-02-30', issued_on: '1800-01-01' }), CANDIDATES)!;
    expect(out).toMatchObject({ expires_on: null, issued_on: null, confidence: 'low' });
    expect(out.notes).toMatch(/could not be read as a real date/);
  });

  it('flags an end date before the issue date', () => {
    const out = cleanModelOutput(answer({ issued_on: '2028-01-01', expires_on: '2027-01-01' }), CANDIDATES)!;
    expect(out.confidence).toBe('low');
    expect(out.notes).toMatch(/before the issue date/);
  });

  it('removes long numbers (license or card numbers) but keeps dates', () => {
    expect(removeLongNumbers('Card 1234 5678 9012, license S123-456-789, valid 2027-01-31 or 01-31-2027')).toBe(
      'Card [number removed], license S[number removed], valid 2027-01-31 or 01-31-2027',
    );
    const out = cleanModelOutput(answer({ issuer_name: 'Provider #88812345', notes: 'Certificate no. 99887766.' }), CANDIDATES)!;
    expect(out.issuer_name).toBe('Provider #[number removed]');
    expect(out.notes).toContain('[number removed]');
  });

  it('warns the reviewer when the document tried to give instructions', () => {
    const out = cleanModelOutput(answer({ instructions_detected: true }), CANDIDATES)!;
    expect(out.instructions_detected).toBe(true);
    expect(out.notes).toMatch(/tries to give instructions/);
  });

  it('flags a visible ID or account number so the original is not kept', () => {
    const out = cleanModelOutput(answer({ sensitive_numbers_visible: true }), CANDIDATES)!;
    expect(out.sensitive_numbers_visible).toBe(true);
    expect(out.notes).toMatch(/will not be kept/);
    expect(cleanModelOutput(answer(), CANDIDATES)!.sensitive_numbers_visible).toBe(false);
  });

  it('cuts very long text', () => {
    const out = cleanModelOutput(answer({ issuer_name: 'A'.repeat(500), notes: 'B'.repeat(1000) }), CANDIDATES)!;
    expect(out.issuer_name).toHaveLength(120);
    expect(out.notes!.length).toBeLessThanOrEqual(300);
  });
});

describe('candidate credential types come from the rule pack', () => {
  let afc: LoadedPack;
  let truck: LoadedPack;
  beforeAll(async () => {
    afc = await miAfc();
    truck = await phlFoodTruck();
  });

  it('lists the pack\'s credential types for one kind of subject', () => {
    const people = candidatesFor(afc, 'person').map((c) => c.credential_type);
    expect(people).toContain('mi-afc.dcs.cpr');
    expect(new Set(people).size).toBe(people.length); // no repeats
    // Nothing from another pack or another subject kind.
    expect(people.every((t) => t.startsWith('mi-afc.'))).toBe(true);
    const homes = candidatesFor(afc, 'home').map((c) => c.credential_type);
    expect(homes).not.toContain('mi-afc.dcs.cpr');
  });

  it('works the same for a different industry', () => {
    const kinds = Object.keys(truck.pack.subject_kinds);
    const all = kinds.flatMap((k) => candidatesFor(truck, k));
    expect(all.length).toBeGreaterThan(0);
  });
});

describe('the first check against what the uploader said', () => {
  it('names the expected type in the instruction, only when it is one of the choices', () => {
    const withExpected = buildReadParams({ bytes: SAMPLE.pdf(), mediaType: 'application/pdf', candidates: CANDIDATES, expected: 'mi-afc.dcs.cpr' });
    const text = (withExpected.messages[0]!.content as { type: string; text?: string }[])[1]!.text!;
    expect(text).toMatch(/says it is this credential type/);
    expect(text).toContain('{"credential_type":"mi-afc.dcs.cpr","name":"CPR"}');

    const unknown = buildReadParams({ bytes: SAMPLE.pdf(), mediaType: 'application/pdf', candidates: CANDIDATES, expected: 'not.in.list' });
    expect((unknown.messages[0]!.content as { text?: string }[])[1]!.text).toMatch(/No expected credential type/);
  });

  it('keeps the match answer only when an expected type was asked about', () => {
    expect(cleanModelOutput(answer({ matches_expected: 'no' }), CANDIDATES, 'mi-afc.dcs.cpr')!.matches_expected).toBe('no');
    expect(cleanModelOutput(answer({ matches_expected: 'yes' }), CANDIDATES, null)!.matches_expected).toBeNull();
  });

  it('refuses a match answer outside yes / no / unsure', () => {
    expect(cleanModelOutput(answer({ matches_expected: 'definitely' }), CANDIDATES, 'mi-afc.dcs.cpr')).toBeNull();
  });
});
