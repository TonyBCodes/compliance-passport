-- =============================================================================
-- supabase-shim.sql — TEST ONLY. A tiny stand-in for the parts of Supabase
-- our migration relies on, so the row-level security tests can run on an
-- in-memory Postgres (PGlite) with no Supabase account and no real data.
--
-- On real Supabase these already exist; this file is never run there.
--   - roles "anon" (signed out) and "authenticated" (signed in)
--   - schema "auth" with a users table and auth.uid(), which returns the
--     signed-in user's id. Supabase reads it from the request's login token;
--     here the test sets it with set_config('request.jwt.claim.sub', ...).
-- =============================================================================
create role anon nologin;
create role authenticated nologin;
create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema auth to anon, authenticated;
grant usage on schema public to anon, authenticated;
