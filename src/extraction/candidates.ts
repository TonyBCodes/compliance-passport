/**
 * candidates.ts — works out which credential types the AI worker may pick
 * from, using the rule pack.
 *
 * WHY THIS FILE EXISTS
 *   House rule 3: rules are data. The worker must not know about Michigan
 *   CPR cards or Philadelphia food licenses; it gets a list built from
 *   whichever rule pack the company uses. Limiting the list to the
 *   subject's kind (a person, a home, a truck) also makes wrong matches
 *   less likely.
 */
import type { LoadedPack } from '../engine/index.js';
import type { ExtractionCandidate } from './output-schema.js';

/**
 * candidatesFor — lists the credential types a document about one subject
 * could prove.
 *
 * Takes: a loaded rule pack and the subject's kind (e.g. "person").
 * Returns: one entry per credential type, in pack order, without repeats.
 * Leaves out requirements that no single document proves: bundles
 * ("all_parts", proven by their parts) and hour totals.
 */
export function candidatesFor(loaded: LoadedPack, subjectKind: string): ExtractionCandidate[] {
  const seen = new Map<string, ExtractionCandidate>();
  for (const req of loaded.pack.requirements) {
    if (req.subject_kind !== subjectKind) continue;
    if (req.validity.kind === 'all_parts' || req.validity.kind === 'hour_total') continue;
    const type = req.credential_type ?? req.id;
    if (!seen.has(type)) seen.set(type, { credential_type: type, name: req.name });
  }
  return [...seen.values()];
}

/**
 * uploadChoices — the list shown under "What is this document for?" when
 * someone uploads.
 *
 * Takes: a loaded rule pack, the subject's kind, and the ids of the
 * requirements that apply to this subject right now (from the engine's
 * results, leaving out "not applicable" ones). Returns: the candidates
 * (see candidatesFor) that can prove at least one of those requirements,
 * either as the requirement's own type or through also_satisfied_by.
 * Why: a cook should not have to scroll past nurse licenses. If nothing
 * applies yet (e.g. no role chosen), every candidate is offered instead,
 * so an upload is never blocked by an empty list.
 */
export function uploadChoices(loaded: LoadedPack, subjectKind: string, applicableRequirementIds: string[]): ExtractionCandidate[] {
  const all = candidatesFor(loaded, subjectKind);
  const applicable = new Set(applicableRequirementIds);
  const wanted = new Set<string>();
  for (const req of loaded.pack.requirements) {
    if (!applicable.has(req.id)) continue;
    wanted.add(req.credential_type ?? req.id);
    for (const other of req.also_satisfied_by) wanted.add(other);
  }
  const filtered = all.filter((c) => wanted.has(c.credential_type));
  return filtered.length > 0 ? filtered : all;
}
