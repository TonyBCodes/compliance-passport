# Phase 2: uploads, date reading and reminders

Written Tuesday, Dec 15, 2026 (US Eastern). Read alongside the code; every
file starts with a comment saying what it is for.

## The idea in one paragraph

A person uploads a photo or PDF of a card. The file is checked, scanned for
malware, cleaned of hidden metadata and stored privately. An **isolated AI
worker** (Claude, with no tools and no access to anything else) reads the
credential type, issuer and dates, and its answer is saved as a
**suggestion**. Nothing counts until **a person approves it**; only then is
a verified credential created, and the original file is deleted. A
**reminder job** runs every 15 minutes, re-checks every subject with the
engine, and sends email (Resend) and text (Twilio) reminders on the rule
pack's schedule, at the pack's send time in the recipient's own time zone.

```
upload --checkFile--scan--stripMetadata--store--> awaiting_extraction
          (refused files are recorded, never stored)
awaiting_extraction --AI worker (suggestion only)--> awaiting_review
awaiting_review --a person approves--> verified  (credential created, file deleted)
                --a person rejects---> rejected  (file deleted)
                --nobody, 30 days----> expired_unreviewed (file deleted)

every 15 min: evaluate() --> planReminders() --> Resend / Twilio --> reminder_deliveries
```

## Where things live

| Piece | File | Notes |
|---|---|---|
| File type, size, risky PDF checks | `src/documents/file-checks.ts` | Type from the file's first bytes, not its name |
| Metadata removal (GPS etc.) | `src/documents/metadata.ts` | JPEG and PNG; PDFs pass through (known limit) |
| Malware scan | `src/documents/scanner.ts` | ClamAV `clamd` over the network; fails closed |
| Pipeline steps 1 to 5 | `src/documents/pipeline.ts` | Never creates a credential |
| Human review, retention | `src/documents/review.ts` | Approve, reject, purge after 30 days |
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
| Hold less data | No file names stored; long numbers stripped from AI text; originals deleted after review |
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

## Settings (environment secrets, never in code)

| Name | What it is |
|---|---|
| `ANTHROPIC_API_KEY` | Claude API key, for the AI worker only |
| `CLAMD_HOST`, `CLAMD_PORT` | Where the ClamAV scanner listens (default port 3310) |
| `RESEND_API_KEY`, `RESEND_FROM` | Email sending; `RESEND_FROM` on a domain with SPF, DKIM and DMARC |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_MESSAGING_SERVICE_SID` | Text sending (A2P 10DLC registration per brand) |
| `REMINDER_LINK_SECRET` | At least 32 random characters, for signing reminder links |

## What is deliberately not here yet

- The web app screens (upload button, review screen) and the Supabase
  versions of the storage and database ports. These come with the Next.js
  app. Nothing here touches a live Supabase or Vercel account.
- The storage bucket itself (see the note at the end of the migration).
- A deployed ClamAV server (plan: the official `clamav/clamav` container on
  a small host, reachable only privately).
- The Vercel Cron entry that calls `runReminders` every 15 minutes.
- PDF metadata removal; "please review this upload" nudges; reminders in
  other languages (model v1 change 9).

## Running it

```
npm ci
npm run check-packs
npm run typecheck
npm test     # no keys needed: Claude, ClamAV, Resend and Twilio are stand-ins
```
