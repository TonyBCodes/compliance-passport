/**
 * engine.ts — the website's door to the rules engine and the rule packs.
 *
 * WHAT IT DOES
 *   Loads each rule pack's YAML text (bundled into the site when it is
 *   built, see next.config.ts) through the engine's own loader, which checks
 *   it strictly, and keeps the result in memory so each page does not
 *   re-check it.
 *
 * WHY THE PACK LIST IS HERE
 *   A rule pack is data (house rule 3), but the website still has to know
 *   which files exist so they get bundled. Adding a pack = one import line
 *   and one entry in PACK_TEXTS. No rule is written in this file.
 *
 * "server-only" makes the build fail if a browser-side file imports this,
 * so the engine never ends up in the code sent to visitors' browsers.
 */
import 'server-only';
import { loadRulePack, type LoadedPack } from '@engine/index';
import miAfcText from '../../../rule-packs/us-mi-afc/mi-afc-staff-v0.3.yaml';
import paFoodTruckText from '../../../rule-packs/us-pa-food-truck/pa-food-truck-v0.2.yaml';

/** Pack id -> the pack file's text. The id must match the file's pack.id. */
const PACK_TEXTS: Record<string, string> = {
  'us-mi-afc': miAfcText,
  'us-pa-food-truck': paFoodTruckText,
};

/** Packs already loaded and checked, by id. */
const cache = new Map<string, LoadedPack>();

/**
 * getPack — takes a pack id (e.g. "us-mi-afc"), returns the checked pack,
 * or null when the site does not have that pack. Throws RulePackError if
 * the pack file is broken (which the tests and CI catch long before).
 */
export function getPack(packId: string): LoadedPack | null {
  const cached = cache.get(packId);
  if (cached) return cached;
  const text = PACK_TEXTS[packId];
  if (!text) return null;
  const loaded = loadRulePack(text, packId);
  if (loaded.pack.pack.id !== packId) {
    throw new Error(`Rule pack file registered as "${packId}" says it is "${loaded.pack.pack.id}".`);
  }
  cache.set(packId, loaded);
  return loaded;
}
