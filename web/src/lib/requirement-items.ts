/**
 * requirement-items.ts — sorts a record's credentials ("records on file")
 * and uploads under the requirement each one belongs to, so the staff (or
 * home) page can show ONE collapsible row per requirement instead of the
 * same document appearing in three lists.
 *
 * WHY THIS EXISTS (owner's ask, Fri Dec 18, 2026 ~10:01 PM ET)
 *   The page used to list Requirements, Records on file and Uploaded
 *   documents separately, so one CPR card could show up three times. Now
 *   each requirement row opens to show its own records and uploads, with
 *   the actions for them (review, change or undo, record from your files).
 *
 * HOW SOMETHING IS MATCHED TO A REQUIREMENT
 *   Only from the rule pack (house rule 3: rules are data):
 *     - a credential belongs to a requirement when its credential_type is
 *       the requirement's own type (credential_type, or the requirement id
 *       when none is set) or one listed in also_satisfied_by;
 *     - an upload belongs where its credential belongs once approved;
 *       before that, where the uploader said it was for
 *       (intended_credential_type).
 *   Anything that matches no shown requirement goes in "other", so nothing
 *   ever disappears from the page.
 *
 * Kept free of server and engine imports so tests/requirement-items.test.ts
 * can run it directly with node --test (same idea as attention-groups.ts).
 */

/** The parts of a rule pack requirement this file needs. */
export interface ItemRequirement {
  id: string;
  credential_type?: string | null;
  also_satisfied_by: string[];
}

/** The parts of a credential this file needs. */
export interface ItemCredential {
  id: string;
  credential_type: string;
}

/** The parts of an upload (documents row) this file needs. */
export interface ItemDocument {
  id: string;
  credential_id: string | null;
  intended_credential_type: string | null;
}

/** What one requirement row shows when opened. */
export interface RequirementItems<C, D> {
  credentials: C[];
  documents: D[];
}

/**
 * typesFor — takes a requirement, returns every credential type that can
 * prove it (its own type plus also_satisfied_by).
 */
export function typesFor(req: ItemRequirement): Set<string> {
  return new Set([req.credential_type ?? req.id, ...req.also_satisfied_by]);
}

/**
 * groupByRequirement — sorts credentials and uploads under requirements.
 *
 * Takes: the requirement ids being shown (in page order), the pack's
 * requirements, the record's credentials and its uploads.
 * Returns: { byRequirement, other }. byRequirement maps each shown
 * requirement id to its credentials and uploads (a credential that proves
 * two requirements, e.g. a combined CPR and first aid card, appears under
 * both). other holds what matched none of them.
 */
export function groupByRequirement<C extends ItemCredential, D extends ItemDocument>(
  shownIds: string[],
  requirements: ItemRequirement[],
  credentials: C[],
  documents: D[],
): { byRequirement: Map<string, RequirementItems<C, D>>; other: RequirementItems<C, D> } {
  const reqById = new Map(requirements.map((r) => [r.id, r]));
  const byRequirement = new Map<string, RequirementItems<C, D>>();
  const types = new Map<string, Set<string>>();
  for (const id of shownIds) {
    byRequirement.set(id, { credentials: [], documents: [] });
    const req = reqById.get(id);
    types.set(id, req ? typesFor(req) : new Set([id]));
  }
  const other: RequirementItems<C, D> = { credentials: [], documents: [] };

  /** idsForType — the shown requirement ids that a credential type proves. */
  const idsForType = (type: string | null) => (type ? shownIds.filter((id) => types.get(id)!.has(type)) : []);

  for (const c of credentials) {
    const ids = idsForType(c.credential_type);
    if (ids.length === 0) other.credentials.push(c);
    for (const id of ids) byRequirement.get(id)!.credentials.push(c);
  }

  const credentialType = new Map(credentials.map((c) => [c.id, c.credential_type]));
  for (const d of documents) {
    // Approved: follow its credential. Otherwise: what the uploader said.
    const type = (d.credential_id ? credentialType.get(d.credential_id) : undefined) ?? d.intended_credential_type;
    const ids = idsForType(type ?? null);
    if (ids.length === 0) other.documents.push(d);
    for (const id of ids) byRequirement.get(id)!.documents.push(d);
  }
  return { byRequirement, other };
}
