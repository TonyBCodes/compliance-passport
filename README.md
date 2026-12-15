# Compliance Passport

One engine that tracks credentials (licenses, certifications, clearances) for
many industries and places. Each industry and place is described by a
**rule pack**: a data file the engine reads. The engine code never hard-codes
an industry's rules.

## Stack (approved Monday, Dec 14, 2026, US Eastern)

| Layer | Tool |
|---|---|
| Web app and API | Next.js (TypeScript) on Vercel |
| Database, sign-in, files | Supabase (Postgres with row-level security) |
| Rule packs | YAML files in `rule-packs/`, checked against a schema on every change |
| Document reading | Claude API, in an isolated worker with no tools |
| Email / text messages | Resend / Twilio |
| Payments | Paddle (merchant of record) |

Full reasoning and costs: https://claude.ai/artifact/HCHBmLmUZastyXEVS1JXqx

## Folders

- `rule-packs/` — one folder per pack, e.g. `us-mi-afc/` (Michigan adult foster care).
- `docs/` — design notes.

The engine, database and app folders are added in phase 1.
