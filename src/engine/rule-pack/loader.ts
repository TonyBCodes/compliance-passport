/**
 * loader.ts — reads a rule pack from YAML text and checks it thoroughly.
 *
 * WHY THIS FILE EXISTS
 *   schema.ts checks that each field has the right shape. That is not
 *   enough: a requirement could depend on another that does not exist, or
 *   two requirements could depend on each other in a loop, or a condition
 *   could test an attribute nobody declared (a typo). Any of those would make
 *   the engine give wrong answers quietly. This loader catches them all and
 *   refuses the pack, listing every problem at once so the author can fix
 *   them in one pass.
 *
 * WHAT IT RETURNS
 *   A LoadedPack: the checked pack, a fingerprint (hash) of the exact file
 *   text, and the order in which requirements must be evaluated so that
 *   anything a requirement depends on is worked out before it. The hash is
 *   saved with every evaluation so any status can be traced back to the
 *   exact rule text that produced it (security baseline, "Rule integrity").
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import {
  companyPolicySchema,
  rulePackSchema,
  type CompanyPolicy,
  type Condition,
  type LeafCondition,
  type Requirement,
  type RulePack,
} from './schema.js';

/** A pack that passed every check, ready for the evaluator. */
export interface LoadedPack {
  pack: RulePack;
  /** SHA-256 of the file text: changes if even one character changes. */
  hash: string;
  /** Requirement ids in an order where dependencies always come first. */
  evaluationOrder: string[];
  /** Quick lookup from requirement id to requirement. */
  requirementsById: Map<string, Requirement>;
}

/** Thrown when a pack fails. `problems` lists every issue found. */
export class RulePackError extends Error {
  constructor(
    public readonly problems: string[],
    label = 'rule pack',
  ) {
    super(`The ${label} has ${problems.length} problem(s):\n- ${problems.join('\n- ')}`);
    this.name = 'RulePackError';
  }
}

/**
 * loadRulePackFile — reads a pack from disk and checks it.
 * Takes: a file path. Returns: a LoadedPack. Throws: RulePackError.
 */
export async function loadRulePackFile(path: string): Promise<LoadedPack> {
  const text = await readFile(path, 'utf8');
  return loadRulePack(text, path);
}

/**
 * loadRulePack — checks YAML text and turns it into a LoadedPack.
 * Takes: the YAML text, and a label used in error messages.
 * Returns: a LoadedPack. Throws: RulePackError listing every problem.
 */
export function loadRulePack(yamlText: string, label = 'rule pack'): LoadedPack {
  // Step 1: YAML text -> plain JavaScript data.
  let raw: unknown;
  try {
    raw = parseYaml(yamlText);
  } catch (err) {
    throw new RulePackError([`not valid YAML: ${(err as Error).message}`], label);
  }

  // Step 2: shape check against the schema.
  const parsed = rulePackSchema.safeParse(raw);
  if (!parsed.success) {
    throw new RulePackError(formatZodIssues(parsed.error), label);
  }
  const pack = parsed.data;

  // Step 3: whole-pack checks.
  const problems = crossCheck(pack);

  // Step 4: work out a safe evaluation order (also finds loops).
  const { order, cycleProblem } = evaluationOrderFor(pack.requirements);
  if (cycleProblem) problems.push(cycleProblem);

  if (problems.length > 0) throw new RulePackError(problems, label);

  return {
    pack,
    hash: createHash('sha256').update(yamlText, 'utf8').digest('hex'),
    evaluationOrder: order,
    requirementsById: new Map(pack.requirements.map((r) => [r.id, r])),
  };
}

/**
 * isRealTimeZone — takes a name like "America/Detroit", returns true when
 * the computer's time zone list knows it. Asking Intl (built into
 * JavaScript) to use the zone throws a RangeError for an unknown one.
 */
function isRealTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Turns zod's error list into plain sentences with the path to the field. */
function formatZodIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const where = issue.path.length ? issue.path.join('.') : '(top level)';
    return `${where}: ${issue.message}`;
  });
}

/**
 * crossCheck — every check that needs to see the whole pack at once.
 * Takes: a shape-checked pack. Returns: a list of problems (empty = fine).
 */
function crossCheck(pack: RulePack): string[] {
  const problems: string[] = [];
  const kinds = pack.subject_kinds;
  const reqIds = new Map<string, Requirement>();
  const sourceIds = new Map(pack.sources.map((s) => [s.id, s]));

  // Duplicate ids would make "which requirement?" ambiguous.
  for (const r of pack.requirements) {
    if (reqIds.has(r.id)) problems.push(`requirement id "${r.id}" is used twice`);
    reqIds.set(r.id, r);
  }
  if (sourceIds.size !== pack.sources.length) {
    problems.push('two sources share the same id');
  }

  // Events and links must refer to declared subject kinds.
  for (const [eventId, ev] of Object.entries(pack.events)) {
    if (!kinds[ev.subject_kind]) {
      problems.push(`event "${eventId}" names unknown subject kind "${ev.subject_kind}"`);
    }
  }
  for (const kind of Object.keys(pack.document_retention)) {
    if (!kinds[kind]) problems.push(`document_retention names unknown subject kind "${kind}"`);
  }
  // time_zone_by_value: only on "choice" attributes, every listed answer
  // must be one of the attribute's values, and every zone must be a real
  // time zone. A typo here would quietly put a record on the wrong "today".
  for (const [kindId, kind] of Object.entries(kinds)) {
    for (const [attrId, attr] of Object.entries(kind.attributes)) {
      if (!attr.time_zone_by_value) continue;
      const at = `subject kind "${kindId}" attribute "${attrId}": time_zone_by_value`;
      if (attr.type !== 'choice') {
        problems.push(`${at} only works on a "choice" attribute`);
        continue;
      }
      for (const [value, zone] of Object.entries(attr.time_zone_by_value)) {
        if (!attr.values?.includes(value)) problems.push(`${at} names "${value}", which is not one of the attribute's values`);
        if (!isRealTimeZone(zone)) problems.push(`${at} names unknown time zone "${zone}"`);
      }
    }
  }

  // suggested_for_owner: only on "choice" or "list" attributes, every
  // suggestion must be one of the attribute's values, and a "choice" (one
  // answer only) can suggest just one. A typo here would pre-tick nothing,
  // or a value the save step then throws away, without anyone noticing.
  for (const [kindId, kind] of Object.entries(kinds)) {
    for (const [attrId, attr] of Object.entries(kind.attributes)) {
      if (!attr.suggested_for_owner) continue;
      const at = `subject kind "${kindId}" attribute "${attrId}": suggested_for_owner`;
      if (attr.type !== 'choice' && attr.type !== 'list') {
        problems.push(`${at} only works on a "choice" or "list" attribute`);
        continue;
      }
      if (attr.type === 'choice' && attr.suggested_for_owner.length > 1) {
        problems.push(`${at} can name only one answer, because a "choice" takes one answer`);
      }
      for (const value of attr.suggested_for_owner) {
        if (!attr.values?.includes(value)) problems.push(`${at} names "${value}", which is not one of the attribute's values`);
      }
    }
  }

  // unique_by: ids must not repeat within a kind, and every attribute a
  // rule names must be declared on that kind.
  for (const [kindId, kind] of Object.entries(kinds)) {
    const seen = new Set<string>();
    for (const rule of kind.unique_by) {
      const at = `subject kind "${kindId}" unique_by "${rule.id}"`;
      if (seen.has(rule.id)) problems.push(`${at}: the id is used twice`);
      seen.add(rule.id);
      for (const attr of rule.attributes) {
        if (!kind.attributes[attr]) problems.push(`${at}: names unknown attribute "${attr}"`);
      }
    }
  }

  for (const [linkId, link] of Object.entries(pack.link_types)) {
    if (!kinds[link.from]) problems.push(`link type "${linkId}" starts from unknown subject kind "${link.from}"`);
    if (!kinds[link.to]) problems.push(`link type "${linkId}" points to unknown subject kind "${link.to}"`);
  }

  for (const r of pack.requirements) {
    const at = `requirement "${r.id}"`;
    if (!kinds[r.subject_kind]) {
      problems.push(`${at}: unknown subject kind "${r.subject_kind}"`);
      continue; // the remaining checks all need a valid kind
    }

    // An event the requirement measures from must exist for this kind.
    const checkEvent = (eventId: string, field: string) => {
      const ev = pack.events[eventId];
      if (!ev) problems.push(`${at}: ${field} names unknown event "${eventId}"`);
      else if (ev.subject_kind !== r.subject_kind) {
        problems.push(`${at}: ${field} event "${eventId}" belongs to "${ev.subject_kind}", not "${r.subject_kind}"`);
      }
    };
    if ('event' in r.due) checkEvent(r.due.event, 'due');
    if (r.fresh_for) checkEvent(r.fresh_for.event, 'fresh_for');
    // Document retention counted from an event: same rule as above.
    const retention = r.document_retention ?? pack.document_retention[r.subject_kind];
    if (retention?.keep && typeof retention.counted_from === 'object') {
      checkEvent(retention.counted_from.event, 'document_retention');
    }

    // Conditions: every fact must point at something declared.
    if (r.applies_if) {
      for (const leaf of leavesOf(r.applies_if)) {
        const p = checkFact(pack, r.subject_kind, leaf);
        if (p) problems.push(`${at}: applies_if: ${p}`);
      }
    }

    // Links between requirements must point at real ones of the same kind.
    const linked: Array<[string, string]> = r.depends_on.map((d) => [d, 'depends_on']);
    if (r.validity.kind === 'all_parts') {
      for (const part of r.validity.parts) linked.push([part, 'parts']);
    }
    for (const [otherId, field] of linked) {
      const other = reqIds.get(otherId);
      if (!other) problems.push(`${at}: ${field} names unknown requirement "${otherId}"`);
      else if (other.subject_kind !== r.subject_kind) {
        // Cross-subject links (a truck's permit depending on the business's
        // tax account) need model v1 change 8. Refuse them for now rather
        // than evaluate them wrongly.
        problems.push(`${at}: ${field} "${otherId}" is for "${other.subject_kind}"; links across subject kinds are not supported yet (model v1 change 8)`);
      }
      if (otherId === r.id) problems.push(`${at}: ${field} cannot name itself`);
    }

    // Evidence must name real sources, and the minimum level must be
    // reachable from at least one of them, or the requirement could never
    // be met.
    let bestLevel = 0;
    for (const s of r.evidence.sources) {
      const src = sourceIds.get(s);
      if (!src) problems.push(`${at}: evidence names unknown source "${s}"`);
      else bestLevel = Math.max(bestLevel, src.max_verification_level);
    }
    if (bestLevel > 0 && r.evidence.min_verification_level > bestLevel) {
      problems.push(`${at}: needs verification level ${r.evidence.min_verification_level}, but its sources only reach level ${bestLevel}`);
    }
  }

  // A pack cannot be called verified while any gap is open.
  if (pack.pack.status === 'verified') {
    const withGaps = pack.requirements.filter((r) => r.gaps.length > 0).map((r) => r.id);
    if (withGaps.length) {
      problems.push(`pack is marked verified but these requirements still have gaps: ${withGaps.join(', ')}`);
    }
  }

  return problems;
}

/** Lists every single test inside a condition, however deeply nested. */
export function leavesOf(c: Condition): LeafCondition[] {
  if ('all' in c) return c.all.flatMap(leavesOf);
  if ('any' in c) return c.any.flatMap(leavesOf);
  if ('not' in c) return leavesOf(c.not);
  return [c];
}

/**
 * checkFact — makes sure one test's fact path is declared, and that the
 * operator and values suit the attribute's type.
 * Returns: a problem sentence, or null if the test is fine.
 */
function checkFact(pack: RulePack, kind: string, leaf: LeafCondition): string | null {
  const parts = leaf.fact.split('.');
  const root = parts[0];

  if (root === 'event') {
    const ev = parts[1] ? pack.events[parts[1]] : undefined;
    if (parts.length !== 2 || !ev) return `fact "${leaf.fact}" names an unknown event`;
    if (ev.subject_kind !== kind) return `fact "${leaf.fact}" is an event of "${ev.subject_kind}", not "${kind}"`;
    return checkOperator(leaf, 'date');
  }

  let targetKind = kind;
  let attrName: string | undefined;
  if (root === 'subject') {
    if (parts.length !== 2) return `fact "${leaf.fact}" should look like subject.<attribute>`;
    attrName = parts[1];
  } else {
    // related.<link_type>.<attribute>
    if (parts.length !== 3) return `fact "${leaf.fact}" should look like related.<link_type>.<attribute>`;
    const link = pack.link_types[parts[1]!];
    if (!link) return `fact "${leaf.fact}" names unknown link type "${parts[1]}"`;
    if (link.from !== kind) return `fact "${leaf.fact}": link "${parts[1]}" starts from "${link.from}", not "${kind}"`;
    targetKind = link.to;
    attrName = parts[2];
  }

  const attr = pack.subject_kinds[targetKind]?.attributes[attrName!];
  if (!attr) return `fact "${leaf.fact}": "${targetKind}" has no attribute "${attrName}" (declare it under subject_kinds)`;

  const opProblem = checkOperator(leaf, attr.type);
  if (opProblem) return `fact "${leaf.fact}": ${opProblem}`;

  // For choice and list attributes, compared values must be allowed values.
  if ((attr.type === 'choice' || attr.type === 'list') && attr.values) {
    const used = leaf.equals !== undefined ? [leaf.equals] : (leaf.in ?? []);
    for (const v of used) {
      if (!attr.values.includes(String(v))) {
        return `fact "${leaf.fact}": "${v}" is not one of its declared values (${attr.values.join(', ')})`;
      }
    }
  }
  return null;
}

/** Which operators make sense for which attribute types. */
function checkOperator(leaf: LeafCondition, type: string): string | null {
  const dateOps = ['before', 'on_or_before', 'after', 'on_or_after'] as const;
  const numberOps = ['gt', 'gte', 'lt', 'lte'] as const;
  if (dateOps.some((op) => leaf[op] !== undefined) && type !== 'date') {
    return `date comparisons need a date, but this is a ${type}`;
  }
  if (numberOps.some((op) => leaf[op] !== undefined) && type !== 'number') {
    return `number comparisons need a number, but this is a ${type}`;
  }
  if (type === 'date' && (leaf.equals !== undefined || leaf.in !== undefined)) {
    return 'use before/after (or exists) for dates';
  }
  return null;
}

/**
 * evaluationOrderFor — sorts requirements so each comes after everything it
 * depends on (its depends_on list and, for bundles, its parts).
 * Takes: the requirements. Returns: the order, and a problem sentence if the
 * links form a loop (A needs B, B needs A), which can never be resolved.
 * This is a "topological sort", done with a depth-first walk.
 */
function evaluationOrderFor(requirements: Requirement[]): {
  order: string[];
  cycleProblem: string | null;
} {
  const byId = new Map(requirements.map((r) => [r.id, r]));
  const order: string[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  let cycleProblem: string | null = null;

  const needsOf = (r: Requirement) => [
    ...r.depends_on,
    ...(r.validity.kind === 'all_parts' ? r.validity.parts : []),
  ];

  const visit = (reqId: string, trail: string[]) => {
    if (cycleProblem) return;
    const s = state.get(reqId);
    if (s === 'done') return;
    if (s === 'visiting') {
      cycleProblem = `requirements depend on each other in a loop: ${[...trail, reqId].join(' -> ')}`;
      return;
    }
    const r = byId.get(reqId);
    if (!r) return; // unknown ids are reported by crossCheck
    state.set(reqId, 'visiting');
    for (const need of needsOf(r)) visit(need, [...trail, reqId]);
    state.set(reqId, 'done');
    order.push(reqId);
  };

  for (const r of requirements) visit(r.id, []);
  return { order, cycleProblem };
}

/**
 * loadCompanyPolicy — checks one company's policy against the pack it goes
 * with.
 * Takes: the policy as plain data (from YAML or the database's JSON) and
 * the LoadedPack. Returns: the checked policy. Throws: RulePackError.
 * Why: a policy that names a requirement that does not exist (a typo), or
 * one whose rule does not read an end date from the card, would silently do
 * nothing. Better to refuse it and say why.
 */
export function loadCompanyPolicy(raw: unknown, loaded: LoadedPack, label = 'company policy'): CompanyPolicy {
  const parsed = companyPolicySchema.safeParse(raw);
  if (!parsed.success) throw new RulePackError(formatZodIssues(parsed.error), label);
  const policy = parsed.data;
  const problems: string[] = [];
  if (policy.pack_id !== loaded.pack.pack.id) {
    problems.push(`policy is for pack "${policy.pack_id}", not "${loaded.pack.pack.id}"`);
  }
  for (const reqId of Object.keys(policy.fallbacks)) {
    const req = loaded.requirementsById.get(reqId);
    if (!req) problems.push(`fallbacks names unknown requirement "${reqId}"`);
    else if (req.validity.kind !== 'document_expiry') {
      problems.push(`fallbacks: "${reqId}" does not read an end date from a document, so a fallback has no effect`);
    }
  }
  if (problems.length) throw new RulePackError(problems, label);
  return policy;
}

/** loadCompanyPolicyYaml — the same, starting from YAML text. */
export function loadCompanyPolicyYaml(yamlText: string, loaded: LoadedPack, label = 'company policy'): CompanyPolicy {
  let raw: unknown;
  try {
    raw = parseYaml(yamlText);
  } catch (err) {
    throw new RulePackError([`not valid YAML: ${(err as Error).message}`], label);
  }
  return loadCompanyPolicy(raw, loaded, label);
}
