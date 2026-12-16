/**
 * evaluate.ts — the heart of the engine. Given a rule pack and the facts
 * about one subject, it works out the status of every requirement.
 *
 * WHY IT IS BUILT THIS WAY
 *   - It is a pure function: no database, no clock, no network. "Today" is
 *     passed in as `as_of`. That makes results repeatable: the same facts and
 *     the same pack always give the same answer, which is what an auditor
 *     needs to trust it.
 *   - It never mentions an industry. Everything specific comes from the pack
 *     (house rule 3). A test in tests/engine-is-generic.test.ts fails if
 *     industry words creep into this folder.
 *   - When it cannot be sure, it says so ("needs_review", "not_evaluated")
 *     rather than call something compliant. A false "all good" can hurt a
 *     customer as much as a data leak (security baseline, principle 2).
 *
 * THE STEPS FOR EACH REQUIREMENT
 *   1. Does it apply? (conditions, change 1)
 *   2. Is it a kind the engine cannot judge yet? (hour totals -> not_evaluated)
 *   3. Is it a bundle? Then combine its parts (change 2, "child of").
 *   4. Find proof that counts: the right credential type (including
 *      reciprocal types, change 2 "satisfies"), from an allowed source at a
 *      high enough level (change 4), fresh enough for its event (change 3),
 *      reviewed, and not replaced.
 *   5. Work out the end date and the status.
 *   6. If nothing counts, work out when it is or was due (change 3).
 *   7. If anything it depends on is not in good standing, mark it blocked
 *      (change 2, "depends on" / cascade).
 */
import {
  addPeriod,
  compareDates,
  daysBetween,
  endOfCalendarPeriod,
  subtractPeriod,
  type IsoDate,
} from '../dates.js';
import type { LoadedPack } from '../rule-pack/loader.js';
import type { CompanyPolicy, Requirement, Source } from '../rule-pack/schema.js';
import type {
  CredentialRecord,
  EvaluationInput,
  EvaluationReport,
  RequirementResult,
  RequirementStatus,
} from '../types.js';
import { evaluateCondition } from './conditions.js';

/**
 * How bad each status is, used to combine a bundle's parts (the bundle is as
 * bad as its worst part) and to sort results for display.
 */
export const STATUS_SEVERITY: Record<RequirementStatus, number> = {
  not_applicable: 0,
  met: 1,
  upcoming: 2,
  expiring_soon: 3,
  not_evaluated: 4,
  needs_review: 5,
  blocked: 6,
  missing: 7,
  expired: 8,
};

/** Statuses that count as "in good standing" for depends_on. */
const GOOD_STANDING: RequirementStatus[] = ['met', 'expiring_soon', 'not_applicable'];

/**
 * evaluate — works out every requirement's status for one subject.
 * Takes: a LoadedPack (from loader.ts), the facts (EvaluationInput), and
 * optionally the company's own policy (checked by loadCompanyPolicy).
 * Returns: an EvaluationReport, stamped with the pack's id, version and hash
 * so the result can always be traced to the exact rules used.
 */
export function evaluate(
  loaded: LoadedPack,
  input: EvaluationInput,
  policy?: CompanyPolicy,
): EvaluationReport {
  const { pack, requirementsById, evaluationOrder } = loaded;
  const sources = new Map(pack.sources.map((s) => [s.id, s]));
  // The first (largest) reminder tier decides when "expiring soon" starts.
  const soonDays = Math.max(...pack.reminders.days_before);

  // Results so far, so later requirements can look up ones they depend on.
  // evaluationOrder guarantees dependencies are worked out first.
  const done = new Map<string, RequirementResult>();

  for (const reqId of evaluationOrder) {
    const req = requirementsById.get(reqId)!;
    if (req.subject_kind !== input.subject.kind) continue; // other subject kinds
    done.set(reqId, evaluateOne(req, input, sources, soonDays, done, policy));
  }

  // Report in the order the pack lists them, which is how authors group them.
  const results = pack.requirements
    .filter((r) => done.has(r.id))
    .map((r) => done.get(r.id)!);

  return {
    pack_id: pack.pack.id,
    pack_version: pack.pack.version,
    pack_hash: loaded.hash,
    subject_id: input.subject.id,
    as_of: input.as_of,
    results,
  };
}

/** Works out the status of a single requirement. */
function evaluateOne(
  req: Requirement,
  input: EvaluationInput,
  sources: Map<string, Source>,
  soonDays: number,
  done: Map<string, RequirementResult>,
  policy?: CompanyPolicy,
): RequirementResult {
  const result: RequirementResult = {
    requirement_id: req.id,
    name: req.name,
    status: 'missing',
    due_on: null,
    valid_until: null,
    days_until_expiry: null,
    credential_id: null,
    verification_level: null,
    reasons: [],
    warnings: [],
  };

  // Step 1: does the rule apply to this subject at all?
  if (req.applies_if && !evaluateCondition(req.applies_if, input)) {
    result.status = 'not_applicable';
    result.reasons.push('The "applies only if" conditions are not true for this subject.');
    return result;
  }

  // Step 2: rules the engine cannot judge yet.
  if (req.validity.kind === 'hour_total') {
    result.status = 'not_evaluated';
    result.reasons.push(
      `Needs a running total of ${req.validity.target_hours} hours, which the engine does not count yet (model v1 change 9). Check by hand.`,
    );
    return withDependencies(req, result, done);
  }

  // Step 3: bundles take their status from their parts.
  if (req.validity.kind === 'all_parts') {
    return withDependencies(req, combineParts(req, req.validity.parts, done), done);
  }

  if (req.validity.kind === 'unknown') {
    result.warnings.push('The renewal rule for this requirement is not known yet; it is treated as one-time until it is.');
  }
  for (const gap of req.gaps) result.warnings.push(`Open question in the rule pack: ${gap}`);

  // Step 4: which credentials count as proof?
  const eventDate = (eventType: string): IsoDate | null => latestEvent(input, eventType);
  const types = new Set([req.credential_type ?? req.id, ...req.also_satisfied_by]);
  type Candidate = { cred: CredentialRecord; level: number; validUntil: IsoDate | null };
  const verified: Candidate[] = [];
  const pending: Candidate[] = [];
  let noEndDate: CredentialRecord | null = null;

  for (const cred of input.credentials ?? []) {
    if (!types.has(cred.credential_type)) continue;
    if (cred.review_status === 'rejected' || cred.replaced_by) continue;

    // Change 4: proof must come from a source this rule accepts.
    const src = cred.source_id ? sources.get(cred.source_id) : undefined;
    if (!src || !req.evidence.sources.includes(src.id)) {
      result.warnings.push(
        `Credential ${cred.id} came from ${cred.source_id ? `source "${cred.source_id}"` : 'an unknown source'}, which this rule does not accept.`,
      );
      continue;
    }
    // A source caps how far its proof can be trusted, whatever was claimed.
    const level = Math.min(cred.verification_level, src.max_verification_level);
    if (level < cred.verification_level) {
      result.warnings.push(
        `Credential ${cred.id} claimed level ${cred.verification_level}, but source "${src.id}" can only reach level ${src.max_verification_level}.`,
      );
    }
    if (level < req.evidence.min_verification_level) {
      result.warnings.push(
        `Credential ${cred.id} is at level ${level}; this rule needs at least level ${req.evidence.min_verification_level}.`,
      );
      continue;
    }

    // Change 3: freshness window measured back from an event.
    if (req.fresh_for) {
      const ev = eventDate(req.fresh_for.event);
      if (!cred.issued_on) {
        result.warnings.push(`Credential ${cred.id} has no issue date, so its freshness cannot be checked.`);
        continue;
      }
      if (!ev) {
        result.warnings.push(`Credential ${cred.id} can only be judged against the "${req.fresh_for.event}" date, which is not recorded yet.`);
        continue;
      }
      const earliest = subtractPeriod(ev, req.fresh_for.within);
      if (compareDates(cred.issued_on, earliest) < 0 || compareDates(cred.issued_on, ev) > 0) {
        result.warnings.push(
          `Credential ${cred.id} (issued ${cred.issued_on}) is outside its window: it must be issued between ${earliest} and ${ev}.`,
        );
        continue;
      }
    }

    // Step 5a: when does this proof run out?
    const end = validUntil(req, cred, policy);
    if (end === 'no_end_date') {
      noEndDate = cred;
      continue;
    }
    if (usesCompanyFallback(req, cred, policy)) {
      result.warnings.push(
        `Credential ${cred.id} shows no end date; its end date comes from your company policy, not from a state or county rule.`,
      );
    }
    (cred.review_status === 'verified' ? verified : pending).push({ cred, level, validUntil: end });
  }

  // Pick the best proof: the one that lasts longest (no end = best).
  const best = (list: Candidate[]) =>
    [...list].sort((a, b) => {
      if (a.validUntil === b.validUntil) return b.level - a.level;
      if (a.validUntil === null) return -1;
      if (b.validUntil === null) return 1;
      return compareDates(b.validUntil, a.validUntil);
    })[0];

  const chosen = best(verified);
  if (chosen) {
    // Step 5b: status from the end date.
    result.credential_id = chosen.cred.id;
    result.verification_level = chosen.level;
    result.valid_until = chosen.validUntil;
    if (chosen.validUntil === null) {
      result.status = 'met';
      result.reasons.push(`Met by credential ${chosen.cred.id}, which does not expire.`);
    } else {
      const days = daysBetween(input.as_of, chosen.validUntil);
      result.days_until_expiry = days;
      if (days < 0) {
        result.status = 'expired';
        result.reasons.push(`Credential ${chosen.cred.id} ended on ${chosen.validUntil}.`);
      } else if (days <= soonDays) {
        result.status = 'expiring_soon';
        result.reasons.push(`Credential ${chosen.cred.id} ends on ${chosen.validUntil}, in ${days} day(s).`);
      } else {
        result.status = 'met';
        result.reasons.push(`Met by credential ${chosen.cred.id}, good through ${chosen.validUntil}.`);
      }
      // A "once each calendar quarter" style rule ignores any end date typed
      // on the record: the proof only counts for the period it was done in.
      // Say so, because people reasonably expect a printed or typed end date
      // to count (an owner saw a drill marked "ends Apr 30, 2027" still show
      // as expired, Dec 2026). The wording comes from the pack's own period.
      if (req.validity.kind === 'calendar_period') {
        result.reasons.push(
          `This rule counts proof only for the calendar ${req.validity.period} it was done in` +
            (chosen.cred.issued_on ? ` (done ${chosen.cred.issued_on})` : '') +
            `, so a new one is needed every ${req.validity.period}. An end date typed on the record is not used.`,
        );
      }
    }
    return withDependencies(req, result, done);
  }

  const waiting = best(pending);
  if (waiting || noEndDate) {
    // Proof exists, but a person must look before we call it met.
    result.status = 'needs_review';
    result.credential_id = (waiting?.cred ?? noEndDate)!.id;
    result.reasons.push(
      waiting
        ? `Credential ${waiting.cred.id} has not been reviewed yet.`
        : `Credential ${noEndDate!.id} shows no end date, and neither the rule nor your company policy gives a fallback period, so a person must decide how long it lasts.`,
    );
    return withDependencies(req, result, done);
  }

  // Step 6: no proof. Is it due yet?
  if ('immediately' in req.due) {
    result.status = 'missing';
    result.reasons.push('Required now, and no acceptable proof is on file.');
  } else {
    const ev = eventDate(req.due.event);
    if (!ev) {
      result.status = 'upcoming';
      result.reasons.push(`Due relative to "${req.due.event}", which has not been recorded for this subject yet.`);
    } else {
      const dueOn = req.due.plus
        ? addPeriod(ev, req.due.plus)
        : req.due.minus
          ? subtractPeriod(ev, req.due.minus)
          : ev;
      result.due_on = dueOn;
      // "Due on day X" means it must be in place by day X.
      if (compareDates(input.as_of, dueOn) >= 0) {
        result.status = 'missing';
        result.reasons.push(`Was due by ${dueOn} and no acceptable proof is on file.`);
      } else {
        result.status = 'upcoming';
        result.reasons.push(`Due by ${dueOn}.`);
      }
    }
  }
  return withDependencies(req, result, done);
}

/**
 * validUntil — the last day a credential is good for under this rule.
 * Returns: a date, null for "never expires", or "no_end_date" when the rule
 * needs a printed end date that the credential does not have.
 * For a document_expiry rule the order is: the card's own date, then the
 * pack's fallback (a state or county rule), then the company policy's.
 */
function validUntil(req: Requirement, cred: CredentialRecord, policy?: CompanyPolicy): IsoDate | null | 'no_end_date' {
  const v = req.validity;
  switch (v.kind) {
    case 'one_time':
    case 'unknown':
      return null;
    case 'fixed_period':
      // Ends `period` after the issue date: a 1-year item done on
      // 2026-03-01 is good through 2027-03-01.
      return cred.issued_on ? addPeriod(cred.issued_on, v.period) : 'no_end_date';
    case 'document_expiry':
      if (cred.expires_on) return cred.expires_on;
      if (v.fallback && cred.issued_on) return addPeriod(cred.issued_on, v.fallback);
      {
        const companyFallback = policy?.fallbacks[req.id];
        if (companyFallback && cred.issued_on) return addPeriod(cred.issued_on, companyFallback);
      }
      return 'no_end_date';
    case 'calendar_period':
      return cred.issued_on ? endOfCalendarPeriod(cred.issued_on, v.period) : 'no_end_date';
    default:
      // all_parts and hour_total are handled before this is called.
      return 'no_end_date';
  }
}

/** True when a credential's end date came from the company policy. */
function usesCompanyFallback(req: Requirement, cred: CredentialRecord, policy?: CompanyPolicy): boolean {
  return (
    req.validity.kind === 'document_expiry' &&
    !cred.expires_on &&
    !req.validity.fallback &&
    !!cred.issued_on &&
    !!policy?.fallbacks[req.id]
  );
}

/**
 * combineParts — a bundle's status is its worst applicable part's status,
 * and it is good only until its earliest part runs out.
 */
function combineParts(
  req: Requirement,
  parts: string[],
  done: Map<string, RequirementResult>,
): RequirementResult {
  const partResults = parts.map((p) => done.get(p)).filter((r): r is RequirementResult => !!r);
  const applicable = partResults.filter((r) => r.status !== 'not_applicable');
  const result: RequirementResult = {
    requirement_id: req.id,
    name: req.name,
    status: 'not_applicable',
    due_on: null,
    valid_until: null,
    days_until_expiry: null,
    credential_id: null,
    verification_level: null,
    reasons: [],
    warnings: [],
  };
  if (applicable.length === 0) {
    result.reasons.push('None of the parts of this bundle apply.');
    return result;
  }
  const worst = applicable.reduce((a, b) => (STATUS_SEVERITY[b.status] > STATUS_SEVERITY[a.status] ? b : a));
  result.status = worst.status;
  // The bundle ends when its first part ends.
  const ends = applicable.map((r) => r.valid_until).filter((d): d is IsoDate => !!d).sort(compareDates);
  result.valid_until = ends[0] ?? null;
  // The lowest level among the parts is the bundle's level.
  const levels = applicable.map((r) => r.verification_level).filter((l): l is number => l !== null);
  result.verification_level = levels.length === applicable.length ? Math.min(...levels) : null;
  const dues = applicable.map((r) => r.due_on).filter((d): d is IsoDate => !!d).sort(compareDates);
  result.due_on = dues[0] ?? null;
  if (worst.days_until_expiry !== null) result.days_until_expiry = worst.days_until_expiry;
  result.reasons.push(
    `Bundle of ${applicable.length} part(s); its status is its worst part's: ${applicable
      .map((r) => `${r.requirement_id} is ${r.status}`)
      .join('; ')}.`,
  );
  return result;
}

/**
 * withDependencies — the cascade (change 2, "depends on"). If anything this
 * requirement depends on is not in good standing, this one is blocked, even
 * if its own proof is fine: for example, a license whose required tax
 * account has lapsed cannot be renewed.
 */
function withDependencies(
  req: Requirement,
  result: RequirementResult,
  done: Map<string, RequirementResult>,
): RequirementResult {
  if (result.status === 'not_applicable') return result;
  const bad: string[] = [];
  for (const depId of req.depends_on) {
    const dep = done.get(depId);
    if (!dep) continue;
    if (dep.status === 'not_evaluated') {
      result.warnings.push(`Depends on ${depId}, which the engine cannot judge yet; check it by hand.`);
    } else if (!GOOD_STANDING.includes(dep.status)) {
      bad.push(`${depId} is ${dep.status}`);
    }
  }
  // Only make the status worse, never better: an expired or missing item
  // stays expired or missing, with the blocked reason added.
  if (bad.length > 0 && STATUS_SEVERITY[result.status] < STATUS_SEVERITY.blocked) {
    result.reasons.push(`Blocked: it depends on requirements that are not in good standing (${bad.join('; ')}). Its own status would be "${result.status}".`);
    result.status = 'blocked';
  } else if (bad.length > 0) {
    result.reasons.push(`It also depends on requirements that are not in good standing (${bad.join('; ')}).`);
  }
  return result;
}

/** The most recent date an event of this type happened, or null. */
function latestEvent(input: EvaluationInput, eventType: string): IsoDate | null {
  const dates = (input.events ?? [])
    .filter((e) => e.event_type === eventType)
    .map((e) => e.occurred_on)
    .sort(compareDates);
  return dates.at(-1) ?? null;
}
