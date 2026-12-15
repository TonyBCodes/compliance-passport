# Engine core, phase 1 (model v1 changes 1 to 4)

Written Tuesday, Dec 15, 2026 (US Eastern). This note explains how the pieces
fit together. Read it alongside the code; every file also starts with a
comment saying what it is for.

## The idea in one paragraph

A **rule pack** (YAML in `rule-packs/`) says what each kind of subject must
hold. The **loader** checks the pack and refuses it if anything is wrong. The
**evaluator** takes the pack plus the facts about one subject (its attributes,
links, events and credentials) and returns a status for every requirement,
with plain-English reasons. The **database** stores the facts and the history
of statuses, and row-level security keeps each company's data private. The
engine never contains an industry's rules.

```
rule pack (YAML) --loader--> LoadedPack --+
                                          +--> evaluate() --> statuses + reasons
facts from the database ------------------+         |
                                                    +--> evaluation_results (with pack hash)
```

## Where each model v1 change lives

| Change (from the Engine Stress Test) | In a rule pack | In the engine | In the database |
|---|---|---|---|
| 1. Rules can have conditions (B6) | `applies_if` with `all` / `any` / `not` and tests on `subject.*`, `related.<link>.*`, `event.*` | `evaluator/conditions.ts` | `subjects.attributes`, `subject_links` |
| 2. Rules and credentials link (B1, B13, B14) | `depends_on` (cascade), `also_satisfied_by` (reciprocity), `validity.kind: all_parts` (bundle) | `evaluate.ts`: `withDependencies`, `combineParts` | `credentials.credential_type`, `credentials.replaced_by` |
| 3. Rules measure from an event (B2) | `due: { event, plus/minus }`, `fresh_for: { event, within }` | `evaluate.ts`, step 6 and the freshness check | `subject_events` |
| 4. Evidence rules per source (B10) | `sources` (who holds it, public, consent, max level) and `evidence` (allowed sources, minimum level) | `evaluate.ts`, step 4 (caps the level at the source's maximum) | `credentials.source_id`, `credentials.verification_level` |

## Statuses

From best to worst: `not_applicable`, `met`, `upcoming`, `expiring_soon`,
`not_evaluated`, `needs_review`, `blocked`, `missing`, `expired`.

Two rules keep the engine honest:

- An upload nobody has reviewed is `needs_review`, never `met`.
- A rule the engine cannot judge yet (the 16-hour administrator training,
  which needs hour counters from change 9) is `not_evaluated`, never `met`.

## What is deliberately not here yet

- Changes 5 to 9: overrides and ranked sources, more expiry anchors, private
  requirers, people across companies with consent grants, places, the full
  status machine, hour counters, language packs.
- Links across subject kinds (a truck's permit depending on the business's
  tax account). The loader refuses these for now (needs change 8).
- Company-specific requirements (the "company" requirement source in the
  AFC pack), such as a company choosing to renew a one-time training.
- County-specific renewal periods (needs change 8, places).

## Rule packs and company policies

Renewal periods are normally set by the state or county, so they live in
the rule pack and apply to every customer. A company's own choice where the
rules are silent (for example "treat a CPR card with no date as good for 2
years") lives in a **company policy**: `company-policies/` holds an example,
and the app stores each company's policy in `company_rule_packs.policy`.

For a card's end date the engine uses, in order: the date printed on the
card, the pack's fallback (a state or county rule), the company policy's
fallback (with a warning), and otherwise asks a person (`needs_review`).
- The web app and payments. (The document pipeline and reminders arrived
  in phase 2: see `docs/phase-2-documents-and-reminders.md`.)

## Running it

```
npm ci
npm run check-packs   # checks every rule pack
npm run typecheck
npm test              # engine tests plus row-level security tests
```

The database tests run on PGlite, an in-memory Postgres, with a small
stand-in for Supabase (`tests/db/supabase-shim.sql`). They need no account
and touch no real data.
