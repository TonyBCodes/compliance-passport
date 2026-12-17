/**
 * pack-forms.ts — turns form fields into subject attributes, following the
 * attribute list the rule pack declares (house rule 3: the pack says which
 * attributes exist and what values they may take; this code only reads
 * the form).
 *
 * Kept free of server and engine code (it uses only a type), so
 * tests/pack-forms.test.ts can run it directly.
 */

/** One attribute as a rule pack declares it (same shape as the engine's AttributeDefinition). */
export interface AttributeDef {
  type: 'boolean' | 'text' | 'number' | 'date' | 'choice' | 'list';
  description: string;
  values?: string[];
  /** true when the pack says a record cannot be saved without an answer. */
  required?: boolean;
  /** The words to show next to the box, e.g. "ZIP code". */
  label?: string;
  /** true shows the answer in the list page's one-line "Details" column. */
  summary?: boolean;
  /** For a choice: answer -> IANA time zone the record is then in. */
  time_zone_by_value?: Record<string, string>;
  /** Answers to pre-tick when the company's owner adds themself (e.g. licensee or administrator). */
  suggested_for_owner?: string[];
}

/** One link type as a rule pack declares it (same shape as the engine's link type). */
export interface LinkTypeDef {
  from: string;
  to: string;
  description: string;
  /** true when every "from" record must link to at least one "to" record. */
  required?: boolean;
}

/** The form field name used for an attribute, e.g. "attr:roles". */
export function attrField(name: string): string {
  return `attr:${name}`;
}

/**
 * attributeLabel — takes an attribute's id and definition, returns the
 * words to show for it: the pack's label when it gives one ("ZIP code"),
 * otherwise the id as words ("street_address" -> "Street address").
 */
export function attributeLabel(name: string, def: Pick<AttributeDef, 'label'> | undefined): string {
  if (def?.label) return def.label;
  const words = name.replace(/[._-]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * valueLabel — takes one allowed value of a choice or list attribute,
 * returns the words to show for it.
 *   - Values written as ids ("direct_care_staff") become words
 *     ("Direct care staff").
 *   - Values the pack already writes as words ("St. Clair", "Grand
 *     Traverse") are shown exactly as written. Turning them into words
 *     again would break names like "St. Clair" (the dot would vanish).
 */
export function valueLabel(value: string): string {
  return /^[a-z0-9][a-z0-9._-]*$/.test(value) ? attributeLabel(value, undefined) : value;
}

/**
 * timeZoneFor — works out which time zone a record should be saved with.
 *
 * Takes:
 *   defs        the pack's attribute definitions for this kind of record
 *   attributes  the answers about to be saved
 *   packZone    the pack's own time zone (e.g. America/Detroit)
 *
 * Returns:
 *   - null when no attribute of this kind picks a time zone (e.g. staff),
 *     meaning "leave the record's zone as it is";
 *   - otherwise the zone for the answer given (e.g. Gogebic County ->
 *     America/Menominee), or packZone when the answer is not listed or
 *     missing (e.g. Wayne County keeps Eastern time).
 *
 * Why: "today" for a record is worked out in its own time zone (house rule
 * 8), and which places use which zone is pack data (house rule 3).
 */
export function timeZoneFor(defs: Record<string, AttributeDef>, attributes: Record<string, unknown>, packZone: string): string | null {
  let decides = false;
  for (const [name, def] of Object.entries(defs)) {
    if (!def.time_zone_by_value) continue;
    decides = true;
    const answer = attributes[name];
    if (typeof answer === 'string' && def.time_zone_by_value[answer]) return def.time_zone_by_value[answer];
  }
  return decides ? packZone : null;
}

/**
 * summaryValues — takes the pack's attribute definitions and a record's
 * answers, returns the answers the pack marks "summary: true", in the
 * pack's order (e.g. ["Detroit", "Wayne"]). Used for the one-line
 * "Details" column, so homes can be told apart at a glance.
 */
export function summaryValues(defs: Record<string, AttributeDef>, attributes: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const [name, def] of Object.entries(defs)) {
    if (!def.summary) continue;
    const v = attributes[name];
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) {
      if (v.length) out.push(v.map(String).join(', '));
    } else {
      out.push(String(v));
    }
  }
  return out;
}

/**
 * attributesFromForm — takes the pack's attribute definitions for a subject
 * kind and the submitted form, returns the attributes object to save.
 *
 *   list    every ticked box whose value the pack allows
 *   choice  the chosen value, if the pack allows it
 *   boolean true when the box is ticked
 *   number  the number typed, if it is one
 *   date    a YYYY-MM-DD date
 *   text    the text typed (trimmed, at most 200 characters)
 *
 * Values the pack does not allow are dropped, never saved. Empty answers
 * are left out, so the engine treats them as unknown.
 */
export function attributesFromForm(defs: Record<string, AttributeDef>, form: FormData): Record<string, string | number | boolean | string[]> {
  const out: Record<string, string | number | boolean | string[]> = {};
  for (const [name, def] of Object.entries(defs)) {
    const field = attrField(name);
    switch (def.type) {
      case 'list': {
        const allowed = new Set(def.values ?? []);
        out[name] = form
          .getAll(field)
          .map(String)
          .filter((v) => allowed.has(v));
        break;
      }
      case 'choice': {
        const v = String(form.get(field) ?? '');
        if (def.values?.includes(v)) out[name] = v;
        break;
      }
      case 'boolean':
        out[name] = form.get(field) === 'on';
        break;
      case 'number': {
        const raw = String(form.get(field) ?? '').trim();
        if (raw !== '' && Number.isFinite(Number(raw))) out[name] = Number(raw);
        break;
      }
      case 'date': {
        const v = String(form.get(field) ?? '');
        if (/^\d{4}-\d{2}-\d{2}$/.test(v)) out[name] = v;
        break;
      }
      case 'text': {
        const v = String(form.get(field) ?? '').trim().slice(0, 200);
        if (v) out[name] = v;
        break;
      }
    }
  }
  return out;
}

/**
 * isIsoDateText — takes text, returns true for a real calendar date written
 * YYYY-MM-DD (rejects things like 2026-02-30).
 */
export function isIsoDateText(v: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

/**
 * requiredProblems — checks a record against the pack's "required" flags
 * before it is saved (e.g. staff need at least one role and at least one
 * home they work at).
 *
 * Takes:
 *   attrDefs    the pack's attribute definitions for this kind of record
 *   attributes  the attributes about to be saved (from attributesFromForm)
 *   linkDefs    the pack's link types that start from this kind, by name
 *   linkCounts  how many valid targets were picked for each link type
 *
 * Returns a list of plain-English problems; an empty list means it may be
 * saved. Kept here, free of server code, so it can be tested directly.
 * Why it is data-driven: house rule 3 says the pack, not this code, decides
 * which answers are required, so another industry's pack can differ.
 */
export function requiredProblems(
  attrDefs: Record<string, AttributeDef>,
  attributes: Record<string, unknown>,
  linkDefs: Record<string, LinkTypeDef>,
  linkCounts: Record<string, number>,
): string[] {
  const problems: string[] = [];
  for (const [name, def] of Object.entries(attrDefs)) {
    if (!def.required) continue;
    const value = attributes[name];
    // An empty list, missing value or blank text counts as "no answer".
    // (Booleans are always answered: unticked is false.)
    const empty = value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);
    // Use the pack's label when it has one ("Please fill in ZIP code.").
    const words = def.label ?? humanName(name, def.type === 'list');
    if (empty) problems.push(def.type === 'list' ? `Pick at least one ${words}.` : `Please fill in ${words}.`);
  }
  for (const [name, def] of Object.entries(linkDefs)) {
    if (!def.required) continue;
    if ((linkCounts[name] ?? 0) < 1) problems.push(`Pick at least one ${humanName(def.to, false)} for "${humanName(name, false)}".`);
  }
  return problems;
}

/**
 * humanName — takes a pack name like "roles" or "works_at", returns it as
 * words ("role", "works at"). singular=true drops a trailing "s", so
 * "roles" reads "Pick at least one role."
 */
function humanName(name: string, singular: boolean): string {
  const words = name.replace(/_/g, ' ');
  return singular && words.endsWith('s') ? words.slice(0, -1) : words;
}

/**
 * ownerSuggestedValues — takes the pack's attribute definitions for one
 * kind of record (e.g. staff), returns starting answers for the form a
 * company's owner fills in about themself: each choice or list attribute
 * that has "suggested_for_owner" gets those answers (a choice gets its one
 * answer as text, a list gets the whole list). Other attributes are left
 * out, so their boxes start empty as usual.
 *
 * Why: the person who starts a Michigan AFC company is usually the
 * licensee or administrator (owner's ask, Dec 16, 2026 ET), but which
 * answer fits an owner is pack data (house rule 3), not something this
 * code knows. Suggestions that are not allowed values are skipped, so a
 * bad pack can never pre-tick something the save step would throw away.
 */
export function ownerSuggestedValues(defs: Record<string, AttributeDef>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, def] of Object.entries(defs)) {
    const allowed = (def.suggested_for_owner ?? []).filter((v) => def.values?.includes(v));
    if (allowed.length === 0) continue;
    if (def.type === 'list') out[name] = allowed;
    else if (def.type === 'choice') out[name] = allowed[0];
  }
  return out;
}
