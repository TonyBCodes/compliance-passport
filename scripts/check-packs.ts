/**
 * check-packs.ts — checks every rule pack in rule-packs/ against the schema
 * and the loader's whole-pack checks, then checks every example company
 * policy in company-policies/ against the pack it names.
 * Run with `npm run check-packs`.
 *
 * Why: CI runs this on every change, so a broken pack can never be merged.
 * Files without `format_version` are research drafts written for people
 * (like mi-afc-staff-v0.2.yaml). They are listed but not checked.
 * Exits with code 1 if any pack fails, which makes CI fail.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadCompanyPolicyYaml, loadRulePack, RulePackError, type LoadedPack } from '../src/engine/index.js';

/** Lists every .yaml file under a folder, however deep. */
async function yamlFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await yamlFiles(path)));
    else if (/\.ya?ml$/.test(entry.name)) out.push(path);
  }
  return out.sort();
}

let failed = 0;
const packsById = new Map<string, LoadedPack>();
for (const file of await yamlFiles('rule-packs')) {
  const text = await readFile(file, 'utf8');
  if (!/^format_version:/m.test(text)) {
    console.log(`SKIP  ${file} (research draft, no format_version)`);
    continue;
  }
  try {
    const loaded = loadRulePack(text, file);
    packsById.set(loaded.pack.pack.id, loaded);
    console.log(`OK    ${file} (${loaded.pack.requirements.length} requirements)`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${file}`);
    console.log(err instanceof RulePackError ? err.message : String(err));
  }
}
// Company policies: each must match a pack that loaded above.
for (const file of await yamlFiles('company-policies')) {
  const text = await readFile(file, 'utf8');
  const packId = (parseYaml(text) as { pack_id?: string } | null)?.pack_id ?? '';
  const pack = packsById.get(packId);
  try {
    if (!pack) throw new RulePackError([`names pack "${packId}", which is not loaded`], file);
    loadCompanyPolicyYaml(text, pack, file);
    console.log(`OK    ${file} (policy for ${packId})`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${file}`);
    console.log(err instanceof RulePackError ? err.message : String(err));
  }
}
process.exit(failed ? 1 : 0);
