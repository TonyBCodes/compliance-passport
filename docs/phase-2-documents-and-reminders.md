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
**reminder job** runs on a schedule (daily for now, see "Daily reminder emails" below), re-checks every subject with the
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
each run:     evaluate() --> planReminders() --> caps --> one email per address (Resend) --> reminder_deliveries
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
| Signed links | `src/reminders/links.ts` | Ids only; app still asks for sign-in. Also confirm and stop links |
| Address fingerprints | `src/reminders/addresses.ts` | Same SHA-256 as the database's `app.email_fingerprint` |
| Live job, confirm and stop | `web/src/lib/server/reminders.ts`, `web/src/app/api/cron/reminders/route.ts`, `web/src/app/email/` | Server key, read-only except the logs |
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

## Daily reminder emails (added Wed Dec 16, 2026, US Eastern)

What changed when the sending job was wired up:

- **One email per person per day.** Everything due for an address at one
  company is gathered into one email, worst news first (`composeDigestEmail`
  in `src/reminders/messages.ts`). A person whose homes are in two time
  zones can get two (one each morning).
- **The home's time zone.** A staff member keeps the clock of the home they
  work at, because the Michigan pack marks the `works_at` link with
  `time_zone_from_target: true` (`src/engine/subject-zone.ts`). The
  dashboard's "today" follows the same rule.
- **Confirmed addresses only.** A staff member's own email and a company
  login's email are confirmed at once. Any other address gets a "please
  confirm" email and nothing else until its owner presses "Yes" on
  `/email/confirm/<token>`. The database decides this
  (`app.guard_contact_confirmation`); nobody signed in can mark an address
  confirmed.
- **Daily caps** (`reserve_email_send`, checked before every email): 4 per
  address per day across all companies, 300 per company; confirmation
  emails also 2 per address and 25 per company. A held reminder goes out on
  a later run.
- **Stop that sticks.** Every reminder has a "Stop these emails" link and the
  `List-Unsubscribe` headers mail apps use. A stop is remembered per company
  (`email_suppressions`) and cannot be undone by the company, even by
  deleting and re-adding the address.
- **The schedule.** `web/vercel.json` calls `/api/cron/reminders` once a day
  at 16:00 UTC (11 AM Eastern, 10 AM Central in winter; an hour later in
  summer). Vercel's free plan allows only one run a day and may start it
  any time in that hour, so 16:00 UTC is the earliest that is safely after
  9:30 AM in Michigan's Central-time counties. On a paid plan, change it to
  `*/15 * * * *` and reminders go out close to 9:30 AM local everywhere.
- **Off until switched on.** The job sends nothing unless
  `REMINDERS_ENABLED` is `true`, and refuses any caller without
  `CRON_SECRET`.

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

## Saying what an upload is for, the AI first check, and fixing an approval (added Fri Dec 18, 2026, US Eastern)

- **What is this for?** The upload box now has an optional list of the
  requirements that apply to that person (from the rule pack). The pick is
  saved as `documents.intended_credential_type`. It is only a hint: the
  upload still waits for an owner or admin to approve it.
- **AI first check.** When the uploader picked something, the AI reader is
  also asked whether the document looks like it (`yes`, `no` or `unsure`,
  saved in `document_extractions.matches_expected`).
  `src/documents/first-check.ts` turns that, plus the dates read, into a
  short verdict ("AI: looks right", "AI: check closely", "AI: probably
  wrong") shown on the review queue and the review page. It also flags an
  end date that has already passed. It never approves or rejects anything.
  It needs `ANTHROPIC_API_KEY`; without it the page says "No AI check".
- **Undo an approval.** On an approved upload (Review > Recently approved,
  or "Change or undo" on the staff record), an owner or admin can undo the
  approval with a reason. The credential is marked `rejected` (kept for the
  audit trail, no longer counts) and the upload goes back to the queue with
  a fresh 30 days.
- **Change what it counts as.** The same page can move an approval to
  another requirement, or fix its dates, in one step: a new verified
  credential replaces the old one, which is marked `rejected`. Keeping or
  deleting the original is worked out again for the new type.
- **Enforced by the database too.** `app.guard_document_review`
  (migration `20261226000000_upload_purpose_and_undo_approval.sql`) lets
  only a signed-in person undo or change an approval, and marks the old
  credential rejected itself, so an upload can never leave two counting
  credentials behind.

## Settings (environment secrets, never in code)

| Name | What it is |
|---|---|
| `ANTHROPIC_API_KEY` | Claude API key, for the AI worker only |
| `CLAMD_HOST`, `CLAMD_PORT` | Where the ClamAV scanner listens (default port 3310; the Fly.io scanner uses 3311) |
| `CLAMD_TLS_CA`, `CLAMD_TLS_CERT`, `CLAMD_TLS_KEY` | Mutual-TLS certificates for the scanner connection; required unless the scanner is on 127.0.0.1 (see `scanner/README.md`) |
| `RESEND_API_KEY`, `RESEND_FROM` | Email sending; `RESEND_FROM` on a domain with SPF, DKIM and DMARC |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_MESSAGING_SERVICE_SID` | Text sending (A2P 10DLC registration per brand) |
| `REMINDER_LINK_SECRET` | At least 32 random characters, for signing the links in reminder, confirm and stop emails |
| `CRON_SECRET` | At least 16 random characters. Vercel sends it with each scheduled run; the reminder job refuses calls without it |
| `REMINDERS_ENABLED` | `true` to let the daily job send. Anything else = off |
| `NEXT_PUBLIC_SITE_URL` | The site's address, e.g. `https://docredi.com`, used in links inside emails |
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
- A deployed ClamAV server. The server itself is in `scanner/` (official
  `clamav/clamav` image behind stunnel with mutual TLS, for Fly.io); it is
  live once the one-time setup in `scanner/README.md` is done.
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
