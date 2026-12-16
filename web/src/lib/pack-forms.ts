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
    if (empty) problems.push(def.type === 'list' ? `Pick at least one ${humanName(name, true)}.` : `Please fill in ${humanName(name, false)}.`);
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
