-- =============================================================================
-- supabase-shim.sql — TEST ONLY. A tiny stand-in for the parts of Supabase
-- our migration relies on, so the row-level security tests can run on an
-- in-memory Postgres (PGlite) with no Supabase account and no real data.
--
-- On real Supabase these already exist; this file is never run there.
--   - roles "anon" (signed out) and "authenticated" (signed in)
--   - the default "all rights" grants Supabase gives anon and authenticated
--   - schema "auth" with a users table and auth.uid(), which returns the
--     signed-in user's id. Supabase reads it from the request's login token;
--     here the test sets it with set_config('request.jwt.claim.sub', ...).
-- =============================================================================
create role anon nologin;
create role authenticated nologin;
-- The server's own role. Real Supabase has it; our migrations grant it
-- EXECUTE on server-only functions.
create role service_role nologin bypassrls;
create schema auth;
-- email: real Supabase keeps each login's email here; the reminder
-- contact guard (20261223000000) compares addresses against it.
-- email_confirmed_at: set once the person clicked the sign-up confirmation
-- email; accept_company_invite (20261224000000) requires it.
create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema auth to anon, authenticated;
grant usage on schema public to anon, authenticated;

-- Real Supabase gives the API roles every right on any new table in
-- "public" (its default privileges). Copying that here keeps the tests
-- honest: our migrations must take those rights away, not assume they were
-- never given. (Found Dec 14, 2026 ET when the first live project showed
-- the gap that this shim had hidden.)
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant all on sequences to anon, authenticated;
alter default privileges in schema public grant all on functions to anon, authenticated;
