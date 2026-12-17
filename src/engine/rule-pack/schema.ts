/**
 * schema.ts — the official shape of a rule pack (format version 1).
 *
 * WHAT A RULE PACK IS
 *   A YAML file that says, for one industry in one place, which credentials
 *   each kind of "subject" (a person, a home, a food truck...) must hold,
 *   when each is due, how long it stays valid, and what proof counts.
 *   House rule 3: rules are DATA. The engine never contains an industry's
 *   rules; it only knows how to read this format.
 *
 * WHY A SCHEMA
 *   A typo in a rule pack could make the engine say a worker is compliant
 *   when they are not. So every pack is checked against this schema before
 *   it is used, and in CI on every change. Every object is "strict": an
 *   unknown key (for example "applies_iff") is an error, not silently
 *   ignored.
 *
 * WHICH ENGINE CHANGES THIS COVERS (from the Engine Stress Test, model v1)
 *   Change 1 "Rules can have conditions"      -> `applies_if` (Condition)
 *   Change 2 "Rules can link to each other"   -> `depends_on`, `also_satisfied_by`,
 *                                                and `validity.kind: all_parts`
 *   Change 3 "Rules can measure from an event"-> `due.event` and `fresh_for`
 *   Change 4 "Evidence rules per source"      -> `sources` and `evidence`
 *   Later changes (5 to 9) are not in this format yet. Where a pack needs
 *   one (for example hour counters, change 9), the requirement says so with
 *   `validity.kind: hour_total`, and the engine reports "not evaluated"
 *   instead of guessing.
 *
 * This file only checks SHAPE (is each field the right type?). Checks that
 * need the whole pack (does `depends_on` point at a real requirement? is
 * there a loop?) live in loader.ts.
 */
import { z } from 'zod';
import { isIsoDate } from '../dates.js';

// ---------------------------------------------------------------------------
// Small building blocks
// ---------------------------------------------------------------------------

/** A calendar date "YYYY-MM-DD". YAML may hand us a string or a Date. */
const isoDate = z.preprocess(
  // YAML turns an unquoted 2026-12-14 into a JavaScript Date. Convert it
  // back to text so every date in the engine has the same form.
  (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v),
  z.string().refine(isIsoDate, 'must be a real date written YYYY-MM-DD'),
);

/**
 * An id: lower case letters, digits, dots, dashes and underscores.
 * Ids are permanent keys: customer data points at them, so never rename one.
 */
const id = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9._-]*$/,
    'ids use lower case letters, digits, ".", "-" and "_" only',
  );

/**
 * A length of time, in the words the rule uses: { years: 2 } or
 * { days: 30 }. At least one unit must be given.
 */
export const periodSchema = z
  .strictObject({
    days: z.number().int().nonnegative().optional(),
    months: z.number().int().nonnegative().optional(),
    years: z.number().int().nonnegative().optional(),
  })
  .refine(
    (p) => p.days !== undefined || p.months !== undefined || p.years !== undefined,
    'give at least one of days, months or years',
  );
export type Period = z.infer<typeof periodSchema>;

/** Verification levels, lowest to highest. Level 4 is the top tier. */
export const VERIFICATION_LEVELS = {
  1: 'Self-reported',
  2: 'Document on file',
  3: 'Reviewed by a person',
  4: 'Confirmed with the source',
} as const;
const verificationLevel = z.number().int().min(1).max(4);

// ---------------------------------------------------------------------------
// Change 1: conditions ("applies only if")
// ---------------------------------------------------------------------------

/**
 * The operators a single test can use. Exactly one per test.
 *   equals / in       compare text, numbers or true/false
 *   exists            true = the fact has a value; false = it has none
 *   gt gte lt lte     compare numbers
 *   before ... after  compare dates (on_or_* include the same day)
 */
const LEAF_OPERATORS = [
  'equals',
  'in',
  'exists',
  'gt',
  'gte',
  'lt',
  'lte',
  'before',
  'on_or_before',
  'after',
  'on_or_after',
] as const;
export type LeafOperator = (typeof LEAF_OPERATORS)[number];

const scalar = z.union([z.string(), z.number(), z.boolean()]);

/**
 * One test on one fact, for example
 *   { fact: subject.roles, equals: direct_care_staff }
 * A fact is a path:
 *   subject.<attribute>               the subject being checked
 *   related.<link_type>.<attribute>   any subject linked to it (e.g. the home
 *                                     a worker works at)
 *   event.<event_type>                the date that event happened
 * If a fact has several values (a list of roles, or several linked homes),
 * the test passes when ANY one value passes.
 */
const leafSchema = z
  .strictObject({
    fact: z.string().regex(/^(subject|related|event)\.[a-z0-9_.]+$/, 'a fact starts with subject., related. or event.'),
    equals: scalar.optional(),
    in: z.array(scalar).min(1).optional(),
    exists: z.boolean().optional(),
    gt: z.number().optional(),
    gte: z.number().optional(),
    lt: z.number().optional(),
    lte: z.number().optional(),
    before: isoDate.optional(),
    on_or_before: isoDate.optional(),
    after: isoDate.optional(),
    on_or_after: isoDate.optional(),
  })
  .refine(
    (leaf) => LEAF_OPERATORS.filter((op) => leaf[op] !== undefined).length === 1,
    'each test needs exactly one operator (equals, in, exists, gt, gte, lt, lte, before, on_or_before, after, on_or_after)',
  );
export type LeafCondition = z.infer<typeof leafSchema>;

/** A condition is a single test, or all / any / not of other conditions. */
export type Condition =
  | LeafCondition
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition };

export const conditionSchema: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    z.strictObject({ all: z.array(conditionSchema).min(1) }),
    z.strictObject({ any: z.array(conditionSchema).min(1) }),
    z.strictObject({ not: conditionSchema }),
    leafSchema,
  ]),
);

// ---------------------------------------------------------------------------
// Change 3: when something is first due
// ---------------------------------------------------------------------------

/**
 * When a requirement is first due.
 *   { immediately: true }                   due as soon as it applies
 *   { event: hire }                         due on the day of that event
 *   { event: start_work, plus: {days: 30} } due 30 days after it
 *   { event: stay, minus: {days: 10} }      due 10 days before it
 */
const dueSchema = z.union([
  z.strictObject({ immediately: z.literal(true) }),
  z
    .strictObject({
      event: id,
      plus: periodSchema.optional(),
      minus: periodSchema.optional(),
    })
    .refine((d) => !(d.plus && d.minus), 'use plus or minus, not both'),
]);
export type Due = z.infer<typeof dueSchema>;

/**
 * A freshness window (stress-test break B2): a credential only counts if it
 * was issued within `within` BEFORE an event. Example: Philadelphia's
 * License Eligibility Report must be dated no more than 30 days before the
 * license application.
 */
const freshForSchema = z.strictObject({
  event: id,
  within: periodSchema,
});

// ---------------------------------------------------------------------------
// How long a credential stays valid
// ---------------------------------------------------------------------------

/**
 * validity.kind says how the engine works out an end date:
 *   one_time         never expires once done
 *   fixed_period     ends `period` after the issue date
 *   document_expiry  the card carries its own end date. If it has none, use
 *                    `fallback` (when given) after the issue date. A pack's
 *                    fallback must come from a state or county rule; a
 *                    company's own preference goes in its company policy
 *                    (see companyPolicySchema at the end of this file)
 *   calendar_period  counts until the end of the calendar month, quarter or
 *                    year it was done in ("once each calendar quarter")
 *   all_parts        a bundle: met when every applicable part is met
 *                    (parts are listed in `parts`)
 *   hour_total       a running total of hours (needs counters, model v1
 *                    change 9; reported as "not evaluated" for now)
 *   unknown          the renewal rule is not known yet. Evaluated like
 *                    one_time, with a warning on every result
 */
const validitySchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('one_time') }),
  z.strictObject({ kind: z.literal('fixed_period'), period: periodSchema }),
  z.strictObject({
    kind: z.literal('document_expiry'),
    // Only a period a state or county rule sets. Say which rule in the
    // requirement's citation or notes.
    fallback: periodSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal('calendar_period'),
    period: z.enum(['month', 'quarter', 'year']),
  }),
  z.strictObject({ kind: z.literal('all_parts'), parts: z.array(id).min(1) }),
  z.strictObject({
    kind: z.literal('hour_total'),
    target_hours: z.number().positive(),
    period: z.enum(['calendar_year', 'license_cycle']),
    note: z.string().optional(),
  }),
  z.strictObject({ kind: z.literal('unknown') }),
]);
export type Validity = z.infer<typeof validitySchema>;

// ---------------------------------------------------------------------------
// Change 4: evidence sources
// ---------------------------------------------------------------------------

/**
 * Where proof of a credential lives, and how far it can be trusted.
 *   held_by: who holds the record of truth
 *     subject      the person or business (a card in their wallet)
 *     operator     the business using the app, in its own files (a
 *                  training sign-in sheet in a staff file)
 *     issuer       the agency or trainer that issued it
 *     third_party  someone else (an insurer files a bond; a vet holds vaccines)
 *     registry     a lookup service, public or private
 *   public: can anyone look it up?
 *   consent_required: does a lookup need the subject's recorded permission?
 *   max_verification_level: the highest level proof from here can reach.
 *     An uploaded card can never be level 4 "Confirmed with the source";
 *     only a check against the source can.
 */
const sourceSchema = z.strictObject({
  id,
  description: z.string(),
  held_by: z.enum(['subject', 'operator', 'issuer', 'third_party', 'registry']),
  public: z.boolean(),
  consent_required: z.boolean().default(false),
  max_verification_level: verificationLevel,
  url: z.string().url().optional(),
});
export type Source = z.infer<typeof sourceSchema>;

const evidenceSchema = z.strictObject({
  description: z.string(),
  // Which sources may prove this requirement. Proof from any other source
  // does not count.
  sources: z.array(id).min(1),
  // The lowest verification level that counts. Default 1 (anything).
  min_verification_level: verificationLevel.default(1),
});

// ---------------------------------------------------------------------------
// Subjects, attributes, events and links: the vocabulary conditions use
// ---------------------------------------------------------------------------

/**
 * An IANA time zone name such as "America/Detroit" or "America/Menominee".
 * The shape matches the database's check on subjects.time_zone, so a zone
 * the pack names can always be saved. (Whether the zone really exists is
 * checked in loader.ts, which can ask the computer's time zone list.)
 */
const ianaZone = z
  .string()
  .regex(/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)*$/, 'write a time zone like America/Detroit');

/**
 * One attribute a subject can carry, e.g. a person's roles or whether a home
 * is specially certified. Declaring attributes lets the loader catch typos:
 * a condition on "subject.role" (missing "s") fails the check.
 */
const attributeSchema = z.strictObject({
  type: z.enum(['boolean', 'text', 'number', 'date', 'choice', 'list']),
  description: z.string(),
  // For "choice" (one of) and "list" (several of): the allowed values.
  values: z.array(z.string()).min(1).optional(),
  // required: true means the app will not save a record of this kind
  // without an answer. For a "list" that means at least one value ticked
  // (e.g. every staff member needs at least one role). Booleans are always
  // answered (unticked = false), so required changes nothing for them.
  // This is a data-entry rule the pack declares (house rule 3), not a
  // compliance requirement: it never makes a requirement "met" or "missing".
  required: z.boolean().default(false),
  // label: the words shown next to the box in the app, e.g. "ZIP code".
  // Optional: without one, the app turns the attribute's id into words
  // ("street_address" -> "Street address").
  label: z.string().min(1).optional(),
  // summary: true shows this answer in the one-line "Details" column of
  // the list page (e.g. a home's city and county), so people can tell
  // records apart at a glance. Display only; no rule reads it.
  summary: z.boolean().default(false),
  // time_zone_by_value (choice attributes only): the IANA time zone a
  // record is in when it has this answer, e.g. a Michigan home in Gogebic
  // County is on Central time ("America/Menominee"). The app saves that
  // zone on the record, so "today" is worked out where the record really is
  // (house rule 8). Answers not listed keep the pack's own time_zone.
  // Why it lives in the pack: which places use which zone is a fact about
  // a place, i.e. data (house rule 3), not something to hard-code.
  time_zone_by_value: z.record(z.string(), ianaZone).optional(),
  // suggested_for_owner (choice and list attributes only): answers the app
  // ticks in advance when the person who runs the company adds themself as
  // a record of this kind, e.g. "licensee_or_administrator" for a Michigan
  // AFC owner who also works in their homes (owner's ask, Dec 16, 2026 ET).
  // Only a starting suggestion: the person can untick it before saving,
  // and no rule ever reads it. It lives in the pack because which answer
  // fits an owner differs by industry (house rule 3).
  suggested_for_owner: z.array(z.string()).min(1).optional(),
});
export type AttributeDefinition = z.infer<typeof attributeSchema>;

/**
 * One "no duplicates" rule for a subject kind: which answers make two
 * records the same thing. For example a home's street address + ZIP code
 * (no two current homes in one company may share them), or its state
 * license number (no two current homes in ANY company may share it).
 *
 * This is a data-entry rule (like "required"), not a compliance rule: it
 * never changes a status. The app enforces it with a fingerprint table in
 * the database (migration 20261221000000).
 */
const uniqueRuleSchema = z.strictObject({
  // Permanent id, part of the stored key name: never rename one.
  id,
  description: z.string(),
  // The attributes that together must not repeat. A record with any of
  // them blank is not checked by this rule.
  attributes: z.array(id).min(1),
  // company: unique within one company. all_companies: unique everywhere.
  across: z.enum(['company', 'all_companies']),
  // How answers are tidied before comparing:
  //   text    lower case, punctuation and extra spaces dropped
  //   address like text, plus common street words shortened the way the
  //           US Postal Service does ("Street" -> "st", "North" -> "n")
  //   code    letters and digits only, upper case ("al-63 0012" -> "AL630012")
  normalize: z.enum(['text', 'address', 'code']).default('text'),
  // What the person sees when they hit this rule, in plain English.
  message: z.string(),
});
export type UniqueRule = z.infer<typeof uniqueRuleSchema>;

const subjectKindSchema = z.strictObject({
  description: z.string(),
  attributes: z.record(id, attributeSchema).default({}),
  unique_by: z.array(uniqueRuleSchema).default([]),
});

/** Something that happens to a subject on a date (hire, application...). */
const eventTypeSchema = z.strictObject({
  subject_kind: id,
  description: z.string(),
});

/** A named link between two subjects, e.g. a person works_at a home. */
const linkTypeSchema = z.strictObject({
  from: id,
  to: id,
  description: z.string(),
  // required: true means every "from" record must link to at least one
  // "to" record before the app saves it (e.g. every staff member must work
  // at at least one home). Like attribute "required", a data-entry rule.
  required: z.boolean().default(false),
  // time_zone_from_target: true means a "from" record keeps the clock of
  // the record it links to. Example: a Michigan staff member works at a
  // home, and the home's county decides its time zone (Gogebic County is
  // on Central time). So the staff member's "today" and the 9:30 AM
  // reminder time follow the home, not the pack's default zone.
  // It lives in the pack because which link carries a place's clock is a
  // fact about the industry (house rule 3); see src/engine/subject-zone.ts.
  time_zone_from_target: z.boolean().default(false),
});

// ---------------------------------------------------------------------------
// Document retention: how long an uploaded original is kept (phase 2)
// ---------------------------------------------------------------------------

/**
 * How long to keep the original file of an approved upload, so it can be
 * shown or printed for an inspection, and when to delete it.
 *
 * Why it is in the rule pack: record-keeping periods are set by the
 * regulator (e.g. Michigan AFC: staff records 2 years after employment
 * ends, R 400.639(2)), so they are rules, and rules are data (house rule
 * 3). Some documents must never be kept at all (house rule 5: driver's
 * license images, background-check reports), and the pack says so too.
 *
 *   keep: true
 *     period        how long, e.g. { years: 2 }
 *     counted_from  "document_date": from the document's issue date (or the
 *                   day it was approved, if it has none)
 *                   { event: <id> }: from an event, e.g. employment_end.
 *                   Until that event is recorded, the file is kept.
 *     citation      the record-keeping rule
 *   keep: false
 *     reason        why the original is deleted right after review
 *
 * When neither the requirement nor the pack says anything, the original is
 * deleted right after review: holding less is the safe default.
 */
const documentRetentionSchema = z.discriminatedUnion('keep', [
  z.strictObject({
    keep: z.literal(true),
    period: periodSchema,
    counted_from: z.union([z.literal('document_date'), z.strictObject({ event: id })]),
    citation: z.string(),
  }),
  z.strictObject({ keep: z.literal(false), reason: z.string() }),
]);
export type DocumentRetention = z.infer<typeof documentRetentionSchema>;

// ---------------------------------------------------------------------------
// Requirements
// ---------------------------------------------------------------------------

const requirementSchema = z.strictObject({
  id,
  name: z.string(),
  subject_kind: id,
  // The kind of credential record that proves it. Defaults to the id.
  credential_type: id.optional(),
  // Change 2, "satisfies": other credential types that also count
  // (reciprocity, or a combined card that covers two requirements).
  also_satisfied_by: z.array(id).default([]),
  // Change 1. Missing = applies to every subject of this kind.
  applies_if: conditionSchema.optional(),
  // Change 3.
  due: dueSchema,
  fresh_for: freshForSchema.optional(),
  validity: validitySchema,
  // Change 2, "depends on": these must be in good standing too, or this
  // requirement is reported as blocked (a cascade).
  depends_on: z.array(id).default([]),
  // Change 4.
  evidence: evidenceSchema,
  // Where the rule comes from, and what is still unverified.
  citation: z.string(),
  source_origin: z.string().optional(),
  record_retention: z.string().optional(),
  // Overrides the pack's document_retention for this requirement's uploads.
  document_retention: documentRetentionSchema.optional(),
  notes: z.string().optional(),
  // Every gap must be closed before the pack can be marked "verified".
  gaps: z.array(z.string()).default([]),
});
export type Requirement = z.infer<typeof requirementSchema>;

// ---------------------------------------------------------------------------
// The whole pack
// ---------------------------------------------------------------------------

export const rulePackSchema = z.strictObject({
  format_version: z.literal(1),
  pack: z.strictObject({
    id,
    name: z.string(),
    version: z.string().regex(/^\d+\.\d+\.\d+(-[a-z0-9.]+)?$/, 'use a version like 0.3.0 or 0.3.0-draft'),
    // draft = being written; reviewed = checked by a person;
    // verified = every gap closed and every rule checked against its source.
    status: z.enum(['draft', 'reviewed', 'verified']),
    jurisdiction: z.strictObject({
      country: z.string().length(2),
      region: z.string().optional(),
      locality: z.string().optional(),
    }),
    // The pack's home time zone, used to work out "today" (house rule 8).
    time_zone: z.string(),
    regulator: z.string(),
    last_reviewed: isoDate,
    notes: z.string().optional(),
  }),
  subject_kinds: z.record(id, subjectKindSchema),
  events: z.record(id, eventTypeSchema).default({}),
  link_types: z.record(id, linkTypeSchema).default({}),
  sources: z.array(sourceSchema).min(1),
  reminders: z.strictObject({
    // e.g. [30, 14, 7, 1, 0]: remind 30, 14, 7 and 1 day before, and on expiry.
    days_before: z.array(z.number().int().nonnegative()).min(1),
    send_time_local: z.string().regex(/^\d{2}:\d{2}$/, 'write a time like 09:30'),
  }),
  // Default document retention per subject kind, e.g. { person: {...} }.
  document_retention: z.record(id, documentRetentionSchema).default({}),
  requirements: z.array(requirementSchema).min(1),
});

/** A rule pack exactly as written in YAML, after the shape check. */
export type RulePack = z.infer<typeof rulePackSchema>;

// ---------------------------------------------------------------------------
// Company policy: one company's own choices, kept OUT of the rule pack
// ---------------------------------------------------------------------------

/**
 * A company policy holds a company's own preferences for one rule pack,
 * for example "if a CPR card shows no end date, treat it as good for 2
 * years". Why separate: renewal periods are normally set by the state or
 * county, and those belong in the rule pack, shared by every customer. A
 * company's own preference is not law, so it must never be mixed into the
 * pack, where it would apply to everyone and look official.
 *
 * Order the engine uses for a card's end date:
 *   1. the end date printed on the card
 *   2. the rule pack's fallback (set by a state or county rule)
 *   3. the company policy's fallback (with a warning saying so)
 *   4. none: a person must decide ("needs_review")
 *
 * Stored per company in company_rule_packs.policy in the database.
 */
export const companyPolicySchema = z.strictObject({
  // The rule pack this policy goes with.
  pack_id: id,
  // Requirement id -> how long a card with no end date counts for.
  fallbacks: z.record(id, periodSchema).default({}),
  notes: z.string().optional(),
});
export type CompanyPolicy = z.infer<typeof companyPolicySchema>;
