/**
 * types.ts — the shapes of data the evaluator takes in and gives back.
 *
 * WHY THIS FILE EXISTS
 *   The evaluator is a "pure function": facts in, statuses out, with no
 *   database or network calls inside. That makes it easy to test and means
 *   the same code runs in the web app, in a nightly reminder job, or in a
 *   test. These types describe the facts and the answers. They mirror the
 *   database tables in supabase/migrations, but the engine never talks to
 *   the database itself.
 */
import type { IsoDate } from './dates.js';

/** An attribute value on a subject: true/false, text, a number, or a list. */
export type AttributeValue = string | number | boolean | string[] | null;

/** A thing that must hold credentials: a person, a home, a truck... */
export interface Subject {
  id: string;
  /** Must match one of the pack's subject_kinds, e.g. "person". */
  kind: string;
  /** e.g. { roles: ["direct_care_staff"], hired_on: "2026-01-05" } */
  attributes: Record<string, AttributeValue>;
}

/** Another subject linked to this one, e.g. the home a worker works at. */
export interface RelatedSubject {
  /** The pack's link type, e.g. "works_at". */
  link_type: string;
  subject: Subject;
}

/** Something that happened to the subject on a date (change 3). */
export interface SubjectEvent {
  /** The pack's event type, e.g. "hire". */
  event_type: string;
  /** The local calendar date it happened. */
  occurred_on: IsoDate;
}

/**
 * One credential the subject holds: a card, a certificate, a license.
 * Dates are the issuer's local calendar dates (house rule 8).
 */
export interface CredentialRecord {
  id: string;
  /** What kind of credential this is, e.g. "mi-afc.dcs.cpr". */
  credential_type: string;
  issued_on?: IsoDate | null;
  /** The end date printed on the document, if it has one. */
  expires_on?: IsoDate | null;
  /** Which of the pack's evidence sources this proof came from. */
  source_id?: string | null;
  /** 1 to 4. See VERIFICATION_LEVELS in schema.ts. */
  verification_level: number;
  /**
   * pending  = uploaded, nobody has checked it yet (does NOT count as met)
   * verified = checked and accepted
   * rejected = checked and refused (ignored)
   */
  review_status: 'pending' | 'verified' | 'rejected';
  /** Set when a newer record replaced this one. Old records are ignored. */
  replaced_by?: string | null;
}

/** Everything the evaluator needs to know about one subject. */
export interface EvaluationInput {
  subject: Subject;
  related?: RelatedSubject[];
  events?: SubjectEvent[];
  credentials?: CredentialRecord[];
  /** "Today", in the pack's (or the subject's) time zone. */
  as_of: IsoDate;
}

/**
 * The status of one requirement for one subject. Listed from best to worst
 * as far as the owner is concerned:
 *   not_applicable  the rule does not apply to this subject
 *   met             held and in date
 *   upcoming        not held yet, but not due yet either
 *   expiring_soon   held, but ends within the first reminder tier (e.g. 30 days)
 *   not_evaluated   the engine cannot judge this rule yet (needs a later change)
 *   needs_review    proof exists but no person has accepted it, or it has no
 *                   end date and the rule gives no fallback
 *   blocked         something it depends on is not in good standing
 *   missing         due, and no acceptable proof
 *   expired         was held, and the end date has passed
 */
export type RequirementStatus =
  | 'not_applicable'
  | 'met'
  | 'upcoming'
  | 'expiring_soon'
  | 'not_evaluated'
  | 'needs_review'
  | 'blocked'
  | 'missing'
  | 'expired';

/** The answer for one requirement, with plain-English reasons. */
export interface RequirementResult {
  requirement_id: string;
  name: string;
  status: RequirementStatus;
  /** When it is or was due, if known. */
  due_on: IsoDate | null;
  /** The last day the proof is good for. null = no end (or none held). */
  valid_until: IsoDate | null;
  /** Days from as_of to valid_until (negative once expired). */
  days_until_expiry: number | null;
  /** The credential that was used, if any. */
  credential_id: string | null;
  /** That credential's level after capping at its source's maximum. */
  verification_level: number | null;
  /** Why the engine reached this status, for the owner and for audits. */
  reasons: string[];
  /** Things a person should look at, even when the status is fine. */
  warnings: string[];
}

/** The full answer for one subject, stamped with the exact rules used. */
export interface EvaluationReport {
  pack_id: string;
  pack_version: string;
  /** SHA-256 of the pack text: proves which rules produced this report. */
  pack_hash: string;
  subject_id: string;
  as_of: IsoDate;
  results: RequirementResult[];
}
