/**
 * helpers.ts — small shortcuts shared by the engine tests, so each test can
 * say what it is checking without repeating setup.
 */
import { loadRulePackFile, type CredentialRecord, type LoadedPack } from '../src/engine/index.js';

export const MI_AFC_PATH = 'rule-packs/us-mi-afc/mi-afc-staff-v0.3.yaml';
export const PHL_FOOD_TRUCK_PATH = 'rule-packs/us-pa-phl-food-truck/phl-food-truck-v0.1.yaml';

/** Loads the Michigan AFC pack (checked by the loader). */
export const miAfc = (): Promise<LoadedPack> => loadRulePackFile(MI_AFC_PATH);

/** Loads the Philadelphia food truck pack. */
export const phlFoodTruck = (): Promise<LoadedPack> => loadRulePackFile(PHL_FOOD_TRUCK_PATH);

let nextId = 1;
/**
 * credential — makes a test credential. By default it is verified, level 3,
 * from the "uploaded_certificate" source; pass only what a test cares about.
 */
export function credential(
  credential_type: string,
  fields: Partial<CredentialRecord> = {},
): CredentialRecord {
  return {
    id: `cred-${nextId++}`,
    credential_type,
    source_id: 'uploaded_certificate',
    verification_level: 3,
    review_status: 'verified',
    ...fields,
  };
}

/** Finds one requirement's result in a report, failing loudly if absent. */
export function resultFor(report: { results: { requirement_id: string }[] }, id: string) {
  const r = report.results.find((x) => x.requirement_id === id);
  if (!r) throw new Error(`No result for ${id}`);
  return r as import('../src/engine/index.js').RequirementResult;
}
