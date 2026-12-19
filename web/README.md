# Website (landing page, sign-up, log-in, dashboard)

This folder is the customer-facing website, built with Next.js and meant to
run on Vercel. It is kept separate from the engine (the top-level `src/`) so
the two can change without stepping on each other.

## What is here

| Path | What it is |
|---|---|
| `src/config/brand.ts` | **Every name, word and price on the landing page.** The product name (Docredi) is set here, so renaming is a one-line change. One brand per industry: `afc` (Michigan adult foster care, the default) and `foodtruck` (Philadelphia). |
| `src/app/page.tsx` | The landing page (`/`). Puts the sections in order. |
| `src/components/landing/` | One file per landing-page section. |
| `src/app/signup`, `src/app/login` | Sign-up and log-in pages. |
| `src/app/auth/actions.ts` | The server steps that talk to Supabase Auth. |
| `src/app/auth/callback/route.ts` | Where the confirmation email link lands. |
| `src/app/app/page.tsx` | The signed-in home (`/app`). A placeholder until the dashboard is built. |
| `src/proxy.ts` + `src/lib/supabase/` | Keeps sign-ins fresh and sends signed-out visitors away from `/app`. |

## Running it on your computer

```
cd web
npm ci
cp .env.example .env.local   # then fill in the values (never commit this file)
npm run dev                  # open http://localhost:3000
```

Without the Supabase values the site still runs: the landing page works and
the sign-in pages show a "Preview mode" notice.

To see the food truck brand instead: `NEXT_PUBLIC_BRAND=foodtruck npm run dev`.

## Checks

```
npm run typecheck
npm test
npm run build
```

## Before going live (needs the owner's go-ahead)

1. In Supabase: Authentication > URL Configuration, set the Site URL to the
   real address (e.g. `https://docredi.com`, not `http://localhost:3000`)
   and add `https://<site>/**` to the Redirect URLs list. If the Site URL is
   left as localhost, confirmation emails send people to localhost.
2. In Vercel: create a project with **Root Directory = `web`**, and add the
   three environment variables from `.env.example`.

## Forgot password

`/login` has a "Forgot password?" link to `/forgot-password`, which emails a
one-time link to `/reset-password` where the person picks a new password.
Code: `src/app/auth/actions.ts` (requestPasswordReset, setNewPassword) and
`src/lib/password-reset.ts` (checks, tested in `tests/password-reset.test.ts`).

One live step (owner, by hand): in Supabase, Authentication > Emails >
Reset password, set the subject to "Reset your Docredi password" and paste
`supabase/templates/reset-password.html` as the message body. Until then the
flow still works with Supabase's default email, but only when the link is
opened in the same browser that asked for it, and email scanners can use up
the link before the person clicks it.

## The dashboard (/app)

After logging in, owners and admins manage their company; invited workers
see only their own records.

| Page | What it does |
| --- | --- |
| `/app` | First visit: one-step company setup (turns on the brand's rule pack). After that: Overview, with what needs attention and what is coming up. |
| `/app/homes`, `/app/staff` | Lists with each record's overall status, and an "Add" form. The sections come from `app.sections` in `src/config/brand.ts`; the fields come from the rule pack. |
| `/app/homes/<id>`, `/app/staff/<id>` | One record: every requirement's status with reasons, records on file, uploads, details (roles, homes), dates (hire date...), invite link, reminder emails, archive. |
| `/app/review` | Uploads waiting for a person to approve or reject. |
| `/app/settings` | Rule pack in use, upload setup status, company reminder emails, people with access. |
| `/app/me` | "My documents" for invited workers: their own statuses and uploads. |
| `/join?code=…` | Where a worker's invite link lands (see `src/lib/invite.ts`). |

**How it uses the engine.** Pages import the rules engine from `../src`
(see `next.config.ts`; that is why the site builds with `--webpack`) and
work statuses out live on each page view, in each record's own time zone.
Every read and write goes through the signed-in person's own Supabase
connection, so row-level security decides what they can see and change.

**Uploads are off until these settings exist** (Vercel → Project →
Settings → Environment Variables; never in code):

| Setting | What it is |
| --- | --- |
| `SUPABASE_SECRET_KEY` | Supabase server key (Project Settings → API keys → secret). Stores files and document rows. |
| `DOCUMENT_MASTER_KEYS` | `1:<base64 of 32 random bytes>`. Encrypts every file. Back it up outside the app: if lost, files cannot be opened. |
| `DOCUMENT_LINK_SECRET` | A long random string that signs the 5-minute view links. |
| `CLAMD_HOST`, `CLAMD_PORT` | The ClamAV virus scanner (not on Vercel; a small separate server, see `../scanner/README.md`). Uploads fail closed without it. |
| `CLAMD_TLS_CA`, `CLAMD_TLS_CERT`, `CLAMD_TLS_KEY` | The certificates that encrypt and lock the connection to the scanner (PEM, or base64 of PEM). Required whenever the scanner is not on the same machine; without them uploads are refused rather than sent unencrypted. |
| `ANTHROPIC_API_KEY` | Optional. Without it, reviewers type the dates themselves. |

The private storage bucket `documents` is created by the migration
`supabase/migrations/20261218000000_dashboard_invites_and_self_view.sql`.
