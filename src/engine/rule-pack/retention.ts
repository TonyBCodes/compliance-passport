/**
 * retention.ts — works out how long to keep an approved upload's original
 * file, from the rule pack (see documentRetentionSchema in schema.ts).
 *
 * WHY IN THE ENGINE
 *   The answer depends only on the rule pack and a few dates, never on an
 *   industry hard-coded here (house rule 3). Keeping it pure (no database,
 *   no clock) makes it easy to test.
 */
import { addPeriod, type IsoDate } from '../dates.js';
import type { LoadedPack } from './loader.js';
import type { DocumentRetention } from './schema.js';

/** Used when neither the requirement nor the pack says anything: delete. */
export const DEFAULT_RETENTION: DocumentRetention = {
  keep: false,
  reason: 'The rule pack sets no record-keeping period for this document, so the original is not kept.',
};

/**
 * documentRetentionFor — the retention rule for one credential type.
 *
 * Takes: the loaded pack, the subject's kind and the credential type.
 * Returns: the rule to apply.
 * How: look at every requirement this credential can satisfy (its own,
 * plus any that list it under also_satisfied_by). If ANY of them says
 * "never keep", the original is not kept: the strictest rule wins, because
 * a card that is also an ID must be treated as an ID. Otherwise use the
 * rule of the requirement whose own credential type matches (or the first
 * one), falling back to the pack's default for the subject kind.
 */
export function documentRetentionFor(loaded: LoadedPack, subjectKind: string, credentialType: string): DocumentRetention {
  const { pack } = loaded;
  const reqs = pack.requirements.filter(
    (r) =>
      r.subject_kind === subjectKind &&
      ((r.credential_type ?? r.id) === credentialType || r.also_satisfied_by.includes(credentialType)),
  );
  const ruleOf = (r: (typeof reqs)[number]) => r.document_retention ?? pack.document_retention[subjectKind] ?? DEFAULT_RETENTION;

  const neverKeep = reqs.map(ruleOf).find((rule) => !rule.keep);
  if (neverKeep) return neverKeep;
  const own = reqs.find((r) => (r.credential_type ?? r.id) === credentialType) ?? reqs[0];
  return own ? ruleOf(own) : DEFAULT_RETENTION;
}

/**
 * retainUntil — the last day to keep the original, or null.
 *
 * Takes: the rule, the document's issue date (may be null), the day it was
 * approved, and the date of the event the rule counts from (null if that
 * event has not happened yet).
 * Returns:
 *   - for keep: false  -> the approval day (delete now)
 *   - for an event not yet recorded -> null (keep for now; check again later)
 *   - otherwise the start date plus the period
 */
export function retainUntil(
  rule: DocumentRetention,
  dates: { issued_on: IsoDate | null; approved_on: IsoDate; event_on: IsoDate | null },
): IsoDate | null {
  if (!rule.keep) return dates.approved_on;
  if (rule.counted_from === 'document_date') return addPeriod(dates.issued_on ?? dates.approved_on, rule.period);
  return dates.event_on ? addPeriod(dates.event_on, rule.period) : null;
}
