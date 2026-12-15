-- =============================================================================
-- 20261217000000_tighten_api_grants.sql
-- Takes away the table rights Supabase hands out by default, then gives back
-- only the rights the first two migrations meant to give.
--
-- WHY THIS EXISTS
--   Supabase gives the API roles "anon" (signed out) and "authenticated"
--   (signed in) EVERY right on any new table in the public schema. The first
--   two migrations added the rights they wanted with GRANT, but did not take
--   the default ones away, and our in-memory test database did not have those
--   defaults, so the tests could not see the gap. It showed up when the first
--   live project was set up (Mon Dec 14, 2026, ~11:10 PM ET).
--
--   Row-level security still blocked most of it, because a table with RLS and
--   no matching policy refuses the row. But two things slipped through:
--     1. On documents, an owner/admin could change ANY column (for example
--        storage_path or retain_until), not just the four review columns.
--     2. TRUNCATE (empty a whole table) ignores row-level security.
--   Neither can be reached through the normal app (the API never sends
--   TRUNCATE), but "hold less, allow less" is the rule.
--
-- WHAT IT DOES
--   1. Removes every table and sequence right from anon and authenticated.
--   2. Stops Supabase's "all rights" default for tables, sequences and
--      functions created from now on, so each migration must grant on purpose.
--   3. Grants back exactly the rights listed in the first two migrations.
--   The server's own role (service_role) is not touched.
--
-- TESTS
--   tests/db/supabase-shim.sql now copies Supabase's default rights, so the
--   RLS and review tests fail without this file. tests/db/grants.test.ts
--   checks the full list of rights.
-- =============================================================================

-- 1. Start from nothing.
revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

-- 2. New tables, sequences and functions start with no API rights.
alter default privileges in schema public revoke all on tables    from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke all on functions from anon, authenticated;

-- 3. Give back exactly what the first two migrations intended.
--    Signed-out visitors (anon) get nothing at all.
--    From 20261215000000_engine_core.sql:
grant select, update                 on public.companies          to authenticated;
grant select, insert, update, delete on public.company_members    to authenticated;
grant select                         on public.rule_pack_versions to authenticated;
grant select, insert, update, delete on public.company_rule_packs to authenticated;
grant select, insert, update, delete on public.subjects           to authenticated;
grant select, insert, update, delete on public.subject_links      to authenticated;
grant select, insert, update, delete on public.subject_events     to authenticated;
grant select, insert, update, delete on public.credentials        to authenticated;
grant select, insert                 on public.evaluation_results to authenticated;
grant select                         on public.audit_log          to authenticated;

--    From 20261216000000_documents_and_reminders.sql:
--    documents: people may read, and change only the four review columns.
--    Everything else is written by the server (service_role).
grant select                                                   on public.documents             to authenticated;
grant update (status, reviewed_by, review_note, credential_id) on public.documents             to authenticated;
grant select                                                   on public.document_extractions  to authenticated;
grant select, insert, update, delete                           on public.notification_contacts to authenticated;
grant select                                                   on public.reminder_deliveries   to authenticated;
grant select                                                   on public.document_access_log   to authenticated;
