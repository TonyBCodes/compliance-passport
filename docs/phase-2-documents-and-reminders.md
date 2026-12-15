# Phase 2: uploads, date reading and reminders

Written Monday, Dec 14, 2026 (US Eastern), updated the same day after the
owner asked to keep originals for inspections and to let each person see
their own documents. Read alongside the code; every file starts with a
comment saying what it is for.

## The idea in one paragraph

A person uploads a photo or PDF of a card. The file is checked, scanned for
malware, cleaned of hidden metadata and stored privately. An **isolated AI
worker** (Claude, with no tools and no access to anything else) reads the
credential type, issuer and dates, and its answer is saved as a
**suggestion**. Nothing counts until **a person approves it**; only then is
a verified credential created. The original is **kept, encrypted**, only
when the rule pack says the records must be kept (Michigan AFC: 2 years),
and is deleted automatically when that period ends. ID documents and
anything showing an ID or account number are never kept. A
**reminder job** runs every 15 minutes, re-checks every subject with the
engine, and sends email (Resend) and text (Twilio) reminders on the rule
pack's schedule, at the pack's send time in the recipient's own time zone.

```
upload --checkFile--scan--stripMetadata--store--> awaiting_extraction
          (refused files are recorded, never stored)
awaiting_extraction --AI worker (suggestion only)--> awaiting_review
awaiting_review --a person approves--> verified  (credential created; file kept
                                                   encrypted if the pack says so,
                                                   otherwise deleted)
                --a person rejects---> rejected  (file deleted)
                --nobody, 30 days----> expired_unreviewed (file deleted)

daily: purgeExpiredOriginals() deletes kept files whose period is over
every 15 min: evaluate() --> planReminders() --> Resend / Twilio --> reminder_deliveries
```

## Where things live

| Piece | File | Notes |
|---|---|---|
| File type, size, risky PDF checks | `src/documents/file-checks.ts` | Type from the file's first bytes, not its name |
| Metadata removal (GPS etc.) | `src/documents/metadata.ts` | JPEG and PNG; PDFs pass through (known limit) |
| Malware scan | `src/documents/scanner.ts` | ClamAV `clamd` over the network; fails closed |
| Pipeline steps 1 to 5 | `src/documents/pipeline.ts` | Never creates a credential |
| Human review, retention | `src/documents/review.ts` | Approve, reject, purge unreviewed (30 days) and expired originals |
| Encryption of stored files | `src/documents/encryption.ts` | AES-256-GCM, a key per file, wrapped with a key per company |
| View, print, download | `src/documents/access.ts` | 5-minute signed links; every open logged first |
| Signed tokens | `src/security/tokens.ts` | Shared by reminder and document links |
| How long to keep originals | `src/engine/rule-pack/retention.ts` | From the pack's `document_retention` |
| Storage and database ports | `src/documents/ports.ts` | Supabase versions come with the app |
| AI worker | `src/extraction/claude-reader.ts` | Claude Opus 5.5, structured output, no tools |
| Worker's answer form and checks | `src/extraction/output-schema.ts` | Re-checks dates; strips long numbers |
| Worker's instructions | `src/extraction/prompt.ts` | Document = data, never instructions |
| Choices for the worker | `src/extraction/candidates.ts` | Built from the rule pack (house rule 3) |
| When reminders go out | `src/reminders/plan.ts` | Pure logic; schedule from the pack |
| Time zones | `src/reminders/time.ts` | 9:30 AM local, correct across daylight saving |
| Signed links | `src/reminders/links.ts` | Ids only; app still asks for sign-in |
| Wording | `src/reminders/messages.ts` | English only for now |
| Resend and Twilio | `src/reminders/senders.ts` | Plain `fetch`, easy to test |
| The job | `src/reminders/run.ts` | Fresh evaluation every run |
| Tables | `supabase/migrations/20261216000000_documents_and_reminders.sql` | RLS, comments, review guard |

## The safety rules, and what enforces each

| Rule | Enforced by |
|---|---|
| Uploads never count until a person verifies them | `pipeline.ts` creates no credential; `review.ts` needs a reviewer; the database trigger `app.guard_document_review` refuses any verify/reject without a signed-in person (tested in `tests/db/document-review.test.ts`) |
| A document can never change a rule | The worker can only choose a credential type from the pack's own list and fill two dates; the reviewer's values are checked against the pack |
| The AI step has no tools and no credentials | No `tools` in the request; `tests/extraction/isolation.test.ts` fails if the worker imports database, storage, socket, file or reminder code |
| AI output is checked against a strict schema | Structured output plus `cleanModelOutput` |
| Hold less data | No file names stored; long numbers stripped from AI text; originals kept only where the pack cites a record-keeping rule, never for IDs or background checks, never when the reviewer says an ID/account number is visible, and deleted when the period ends |
| Kept originals are unreadable without our key | `encryption.ts`, on top of Supabase's own disk encryption; a file opens only for its own company and document (`tests/documents/encryption.test.ts`) |
| Every view and print is recorded | `access.ts` writes `document_access_log` before decrypting; the table is append-only |
| A person sees only their own records | `subjects.account_user_id` plus the `*_self_read` policies; read-only (`tests/db/document-review.test.ts`) |
| Malware scan, fail closed | `ClamdScanner` returns "error" on any doubt, and the pipeline refuses the file |
| One company cannot see another's uploads, contacts or reminders | RLS on all four new tables (`tests/db/rls.test.ts`) |
| No texts without consent; opt-outs respected | Database check on `notification_contacts`; `plan.ts` skips opted-out contacts |
| Signed, expiring links; never ask for credentials | `links.ts` (14 days); `messages.ts` wording |

## Reminder timing, in plain words

The pack says `days_before: [30, 14, 7, 1, 0]` and `send_time_local: "09:30"`.
The **lapse date** is the first day out of compliance: the day after a card's
last good day, or the due date for something never held. A tier of N days
goes out N days before the lapse date; tier 0 goes out on the lapse date
(the expired alert). Messages go out from 9:30 AM until 8 PM in the
recipient's time zone (or the subject's, if the recipient has none). If the
job was down, it catches up the same day. If several tiers were missed, only
the newest one is sent, with the true days left. Each send is remembered, so
nobody gets the same reminder twice. Pending uploads do not stop reminders;
an approved renewal does.

## Keeping originals for inspections

The rule pack decides, never the code (house rule 3). Michigan AFC v0.3 says:

| What | Kept for | Rule |
|---|---|---|
| Staff documents (training cards, TB, CPR...) | 2 years after employment ends | R 400.639(2); training proof is part of the staff record, R 400.629(7) |
| Home documents (drills, inspections...) | 2 years from the document date | R 400.715, R 400.649, R 400.693(3) |
| Driver's license, background check | Never kept (only dates and checks are) | Security baseline |

Source: the Michigan AFC licensing rules (single ruleset) filed Nov 3, 2025,
on michigan.gov (https://www.michigan.gov/lara/-/media/Project/Websites/lara/bchs/afc/AFC-single-ruleset-final.pdf). Small group homes licensed under the older R 400.14xxx rules
keep records 3 years (R 400.14208); if any of the owner's homes are licensed
that way, the pack needs a second rule.

How it works:

- The reviewer answers "Is an SSN, driver's license, state ID, bank or card
  number visible?" (the AI's guess pre-fills it). Yes = the original is
  deleted; only the dates are kept.
- Each file gets its own random key; that key is locked with the company's
  key, which is derived from a numbered master key (`DOCUMENT_MASTER_KEYS`).
  New master keys can be added; old files keep opening with the old key.
- To view or print, the app asks `requestDocumentAccess` for a link valid
  5 minutes. Opening it checks access again, writes the access log, then
  decrypts. Responses are never cached.
- `purgeExpiredOriginals` runs daily. A staff file gets its delete date
  when `employment_end` is recorded.

## People seeing their own records

A subject (an employee, a food truck operator) can be linked to a sign-in
with `subjects.account_user_id`. That person can then **read** their own
subject row, documents, credentials, results and access log, and nothing
of anyone else's. They cannot change anything. Archiving the subject ends
their access.

## Settings (environment secrets, never in code)

| Name | What it is |
|---|---|
| `ANTHROPIC_API_KEY` | Claude API key, for the AI worker only |
| `CLAMD_HOST`, `CLAMD_PORT` | Where the ClamAV scanner listens (default port 3310) |
| `RESEND_API_KEY`, `RESEND_FROM` | Email sending; `RESEND_FROM` on a domain with SPF, DKIM and DMARC |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_MESSAGING_SERVICE_SID` | Text sending (A2P 10DLC registration per brand) |
| `REMINDER_LINK_SECRET` | At least 32 random characters, for signing reminder links |
| `DOCUMENT_MASTER_KEYS` | `1:<base64 of 32 random bytes>`; add `,2:<...>` to rotate. **Back it up somewhere safe: if it is lost, kept files cannot be opened** |
| `DOCUMENT_LINK_SECRET` | At least 32 random characters, for signing view/print links |

## The live database

Applied Mon Dec 14, 2026, about 11:10 PM ET, with the owner's go-ahead, to a
new Supabase project named **compliance-passport** (region us-east-2). All
four migrations in `supabase/migrations/` are applied. A schema fingerprint
(tables, columns, comments, policies, triggers, constraints, indexes and
rights) matched the tested in-memory database exactly. Supabase's security
checker has one expected warning: signed-in users can call
`create_company`, which is how a new customer sets up their company.

## What is deliberately not here yet

- The web app screens (upload button, review screen) and the Supabase
  versions of the storage and database ports. These come with the Next.js
  app. Nothing here touches a live Supabase or Vercel account.
- The storage bucket itself (see the note at the end of the migration), and
  the app's Supabase keys in Vercel.
- A deployed ClamAV server (plan: the official `clamav/clamav` container on
  a small host, reachable only privately).
- The Vercel Cron entry that calls `runReminders` every 15 minutes.
- A cloud key service (KMS) to hold the master key, which would also allow
  destroying one company's key on request. Today the key is an environment
  secret.
- PDF metadata removal; "please review this upload" nudges; reminders in
  other languages (model v1 change 9).

## Running it

```
npm ci
npm run check-packs
npm run typecheck
npm test     # no keys needed: Claude, ClamAV, Resend and Twilio are stand-ins
```
