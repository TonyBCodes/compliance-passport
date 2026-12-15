/**
 * engine-is-generic.test.ts — guards house rule 3 ("rules are data").
 *
 * It reads every engine source file and fails if its CODE mentions a
 * specific industry, place or rule pack. Comments are skipped on purpose:
 * explaining a feature with a real example ("a CPR card carries its own end
 * date") helps a reader and cannot change how the engine behaves. If this test fails, the fix is almost never
 * to change this list: it is to move the rule into a rule pack (and, if the
 * format cannot express it, to extend the format and its schema and tests).
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** Words that would mean an industry's or a place's rule leaked into code. */
const FORBIDDEN = [
  /\bafc\b/i, /foster/i, /michigan/i, /\blara\b/i, /\bcpr\b/i, /first.?aid/i,
  /food/i, /truck/i, /philadelphia/i, /\bphl\b/i, /pennsylvania/i, /vending/i,
  /us-mi/i, /us-pa/i, /\bR 400\./, /direct_care/i,
];

/**
 * withoutComments — removes /* block *\/ and // line comments, so only code
 * is checked. (Simple on purpose: good enough for our own source files.)
 */
function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

async function sourceFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await sourceFiles(p)));
    else if (e.name.endsWith('.ts')) out.push(p);
  }
  return out;
}

describe('the engine contains no industry rules', () => {
  it('no engine file names an industry, place or pack', async () => {
    const hits: string[] = [];
    for (const file of await sourceFiles('src/engine')) {
      const text = withoutComments(await readFile(file, 'utf8'));
      for (const pattern of FORBIDDEN) {
        if (pattern.test(text)) hits.push(`${file} mentions ${pattern}`);
      }
    }
    expect(hits).toEqual([]);
  });
});
