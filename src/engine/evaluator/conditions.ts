/**
 * conditions.ts — decides whether a rule's "applies only if" test is true
 * for one subject (model v1 change 1, stress-test break B6).
 *
 * WHY THIS FILE EXISTS
 *   Almost every real rule only applies to some subjects: "direct care staff
 *   only", "only if the home is specially certified", "only trucks in a
 *   vending district". Rule packs write these as conditions. This file reads
 *   them generically: it knows nothing about AFC or food trucks, only about
 *   facts, operators, and all / any / not.
 */
import { compareDates, isIsoDate } from '../dates.js';
import type { Condition, LeafCondition } from '../rule-pack/schema.js';
import type { AttributeValue, EvaluationInput } from '../types.js';

/**
 * evaluateCondition — is this condition true for this subject?
 * Takes: a condition from a rule pack and the facts about the subject.
 * Returns: true or false.
 */
export function evaluateCondition(c: Condition, input: EvaluationInput): boolean {
  if ('all' in c) return c.all.every((x) => evaluateCondition(x, input));
  if ('any' in c) return c.any.some((x) => evaluateCondition(x, input));
  if ('not' in c) return !evaluateCondition(c.not, input);
  return evaluateLeaf(c, input);
}

/**
 * resolveFact — finds every value a fact path points to.
 * Takes: a path like "subject.roles" and the facts. Returns: a flat list of
 * values (possibly empty).
 * Why a list: a person can hold several roles, and can work at several
 * homes. A test passes if ANY of the values passes, which is how people
 * read "applies to direct care staff" or "if the home is certified".
 */
export function resolveFact(path: string, input: EvaluationInput): Array<string | number | boolean> {
  const [root, a, b] = path.split('.');
  let raw: AttributeValue[] = [];

  if (root === 'subject') {
    raw = [input.subject.attributes[a!] ?? null];
  } else if (root === 'related') {
    raw = (input.related ?? [])
      .filter((r) => r.link_type === a)
      .map((r) => r.subject.attributes[b!] ?? null);
  } else if (root === 'event') {
    raw = (input.events ?? []).filter((e) => e.event_type === a).map((e) => e.occurred_on);
  }

  // Flatten lists and drop empty values, so "no value" is simply [].
  const out: Array<string | number | boolean> = [];
  for (const v of raw) {
    if (v === null || v === undefined) continue;
    if (Array.isArray(v)) out.push(...v);
    else out.push(v);
  }
  return out;
}

/** Checks one test against the fact's values. */
function evaluateLeaf(leaf: LeafCondition, input: EvaluationInput): boolean {
  const values = resolveFact(leaf.fact, input);

  // "exists" is about whether there is any value at all.
  if (leaf.exists !== undefined) return leaf.exists === values.length > 0;

  // Every other operator: true if any one value passes.
  return values.some((v) => valuePasses(v, leaf));
}

/** Does a single value pass the leaf's (single) operator? */
function valuePasses(v: string | number | boolean, leaf: LeafCondition): boolean {
  if (leaf.equals !== undefined) return v === leaf.equals;
  if (leaf.in !== undefined) return leaf.in.includes(v);

  if (typeof v === 'number') {
    if (leaf.gt !== undefined) return v > leaf.gt;
    if (leaf.gte !== undefined) return v >= leaf.gte;
    if (leaf.lt !== undefined) return v < leaf.lt;
    if (leaf.lte !== undefined) return v <= leaf.lte;
  }

  // Date comparisons. A badly formed date never passes, so bad data can
  // not accidentally make a rule apply or stop applying.
  if (typeof v === 'string' && isIsoDate(v)) {
    if (leaf.before !== undefined) return compareDates(v, leaf.before) < 0;
    if (leaf.on_or_before !== undefined) return compareDates(v, leaf.on_or_before) <= 0;
    if (leaf.after !== undefined) return compareDates(v, leaf.after) > 0;
    if (leaf.on_or_after !== undefined) return compareDates(v, leaf.on_or_after) >= 0;
  }
  return false;
}
