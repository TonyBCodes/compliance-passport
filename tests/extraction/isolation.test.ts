/**
 * isolation.test.ts — keeps the AI worker isolated as the code grows.
 *
 * Security baseline: "Process uploads in an isolated step with no access to
 * other data" and "The AI reading step has no tools and no credentials."
 * This test reads the worker's source files and fails if any of them
 * imports database, storage, network-socket, file-system or reminder code,
 * or declares tools. If someone later needs one of these in the worker,
 * this test forces a deliberate, reviewed decision instead of a quiet
 * slip.
 */
import { readdir, readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';

const WORKER_DIR = 'src/extraction';

/** Every import a worker file may use. Anything else fails the test. */
const ALLOWED_IMPORTS = new Set([
  '@anthropic-ai/sdk',
  '@anthropic-ai/sdk/helpers/beta/zod',
  'zod',
  '../engine/dates.js',
  '../engine/index.js', // types only (LoadedPack), in candidates.ts
  '../documents/file-checks.js', // the AllowedMediaType type only
  './output-schema.js',
  './prompt.js',
]);

describe('the AI worker stays isolated', () => {
  it('imports nothing outside its allow-list (no database, storage, sockets, files or reminders)', async () => {
    const files = (await readdir(WORKER_DIR)).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const source = await readFile(`${WORKER_DIR}/${file}`, 'utf8');
      const imports = [...source.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]!);
      for (const spec of imports) {
        expect(ALLOWED_IMPORTS.has(spec), `${file} imports "${spec}"`).toBe(true);
      }
      // No dynamic imports or require() either.
      expect(source, `${file} uses a dynamic import`).not.toMatch(/\bimport\(|\brequire\(/);
    }
  });

  it('never declares tools for the model', async () => {
    const source = await readFile(`${WORKER_DIR}/claude-reader.ts`, 'utf8');
    // Code lines only (comments mention the word "tools" on purpose).
    const code = source
      .split('\n')
      .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
      .join('\n');
    expect(code).not.toMatch(/\btools\s*:/);
    expect(code).not.toMatch(/tool_choice|mcp_servers|container\s*:/);
  });
});
