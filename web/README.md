# Website (landing page, sign-up, log-in)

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
