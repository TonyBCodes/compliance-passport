/**
 * unique-keys.ts — turns a record's answers into the "fingerprints" the
 * database uses to refuse duplicates (table subject_unique_keys, migration
 * 20261221000000_company_details_and_duplicate_keys.sql).
 *
 * WHICH answers must not repeat is set by the rule pack ("unique_by" on a
 * subject kind, e.g. a home's street address + ZIP code). This file only
 * knows HOW to compare answers fairly: it tidies them first, so that
 * "123 North Main Street" and "123 N. MAIN ST" count as the same address,
 * then hashes them with SHA-256. Only the hash is stored (house rule 5:
 * hold less data; the answers themselves stay on the record).
 *
 * Kept free of Next.js and database code, so tests/unique-keys.test.ts can
 * run it directly.
 */
import { createHash } from 'node:crypto';

/** One "no duplicates" rule as a rule pack declares it (same shape as the engine's UniqueRule). */
export interface UniqueRuleDef {
  id: string;
  description: string;
  attributes: string[];
  across: 'company' | 'all_companies';
  normalize: 'text' | 'address' | 'code';
  message: string;
}

/** One fingerprint row, ready for the set_subject_keys database function. */
export interface UniqueKey {
  key_name: string;
  scope: 'company' | 'all_companies';
  value_hash: string;
}

/**
 * Street words and their US Postal Service short forms. Used only to
 * COMPARE addresses; what the person typed is saved unchanged.
 * Not an industry or state rule (house rule 3): it is how US addresses are
 * written everywhere.
 */
const ADDRESS_WORDS: Record<string, string> = {
  street: 'st', avenue: 'ave', av: 'ave', road: 'rd', drive: 'dr', lane: 'ln',
  court: 'ct', boulevard: 'blvd', place: 'pl', circle: 'cir', highway: 'hwy',
  parkway: 'pkwy', terrace: 'ter', trail: 'trl', square: 'sq', crossing: 'xing',
  north: 'n', south: 's', east: 'e', west: 'w',
  northeast: 'ne', northwest: 'nw', southeast: 'se', southwest: 'sw',
  apartment: 'apt', suite: 'ste', building: 'bldg', floor: 'fl',
};

/**
 * normalizeValue — takes one answer and how to tidy it, returns the tidied
 * text used for comparing (never shown, never saved).
 *   text    lower case; anything that isn't a letter or digit becomes a
 *           space; runs of spaces become one.
 *   address text, then each street word shortened ("street" -> "st").
 *   code    letters and digits only, upper case ("al-63 0012" -> "AL630012").
 */
export function normalizeValue(value: unknown, mode: UniqueRuleDef['normalize']): string {
  const raw = String(value ?? '');
  if (mode === 'code') return raw.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  const words = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  return (mode === 'address' ? words.map((w) => ADDRESS_WORDS[w] ?? w) : words).join(' ');
}

/** keyName — the stored name of a rule, e.g. "us-mi-afc:home:address". */
export function keyName(packId: string, kind: string, ruleId: string): string {
  return `${packId}:${kind}:${ruleId}`;
}

/**
 * uniqueKeysFor — takes the pack id, the subject kind, that kind's
 * unique_by rules and the answers about to be saved; returns one
 * fingerprint per rule.
 *
 * A rule is skipped when any of its answers is blank (for example a home
 * whose license number is not known yet): "blank" is not a value two
 * homes can clash on.
 *
 * The hash covers the key name too, so the same text under two different
 * rules never looks like the same fingerprint.
 */
export function uniqueKeysFor(packId: string, kind: string, rules: UniqueRuleDef[], attributes: Record<string, unknown>): UniqueKey[] {
  const keys: UniqueKey[] = [];
  for (const rule of rules) {
    const parts = rule.attributes.map((a) => normalizeValue(attributes[a], rule.normalize));
    if (parts.some((p) => p === '')) continue;
    const name = keyName(packId, kind, rule.id);
    // \u001f ("unit separator") cannot be typed into a form, so "1 Main" +
    // "2" can never collide with "1 Main 2" + "".
    const value_hash = createHash('sha256').update(`${name}\u001f${parts.join('\u001f')}`).digest('hex');
    keys.push({ key_name: name, scope: rule.across, value_hash });
  }
  return keys;
}

/**
 * duplicateMessage — takes the database's error message and the rules;
 * returns the pack's plain-English message for the rule that was broken,
 * or null when the error was not a duplicate.
 * set_subject_keys reports a clash as "duplicate_key:<key name>".
 */
export function duplicateMessage(errorMessage: string, packId: string, kind: string, rules: UniqueRuleDef[]): string | null {
  const m = /duplicate_key:([a-z0-9._:-]+)/.exec(errorMessage);
  if (!m) return null;
  const rule = rules.find((r) => keyName(packId, kind, r.id) === m[1]);
  return rule?.message.trim() ?? 'Another record already has these details.';
}
