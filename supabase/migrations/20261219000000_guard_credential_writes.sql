-- 20261219000000_guard_credential_writes.sql
--
-- WHAT THIS IS FOR
--   Two small hardening steps from the security review of Dec 15, 2026
--   (US Eastern). Neither changes what the app does today.
--
--   1. A signed-in person can no longer claim the top verification level
--      ("Confirmed with the source", level 4) or pretend someone else
--      created a credential.
--      Why: an owner or admin can write to the credentials table straight
--      through the database API (using their own sign-in), not only
--      through our screens. Our screens never go above level 3 ("Reviewed
--      by a person"), but the database did not stop a hand-made request
--      from saying level 4. Level 4 is meant for a check against the
--      issuer's own registry, which only our server will do. A false
--      "confirmed" badge is exactly the integrity harm the security
--      baseline warns about. The trigger also fills in created_by with
--      the real signed-in person, so the record of who added a credential
--      cannot be faked.
--
--   2. Nobody gets to run the helper functions in the "app" schema by
--      default. Postgres lets everyone ("PUBLIC") run new functions unless
--      told otherwise. Visitors who are not signed in ("anon") cannot reach
--      the app schema anyway, but we remove the default so we never depend
--      on that alone. Signed-in users keep the explicit grants they need
--      for row-level security (given in earlier migrations and repeated
--      below). Trigger functions do not need EXECUTE to fire.
--
-- Server code (the service role, no signed-in person) is not affected by
-- the trigger, so a future registry check can still record level 4.

-- ---------------------------------------------------------------------------
-- 1. Guard who writes credentials, and at what level
-- ---------------------------------------------------------------------------

-- app.guard_credential_write — runs before every insert or update on
-- credentials. Takes the new row; returns it (with created_by filled in)
-- or refuses with a plain-English error. Does nothing for server code.
create function app.guard_credential_write() returns trigger
language plpgsql set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
begin
  -- No signed-in person means our own server: trusted, left alone.
  if actor is null then
    return new;
  end if;

  -- People top out at "Reviewed by a person" (level 3).
  if new.verification_level > 3 then
    raise exception 'only a check with the issuing source can mark a credential "confirmed with the source" (level 4)';
  end if;

  if tg_op = 'INSERT' then
    -- The record of who added this is always the person adding it.
    new.created_by := actor;
  elsif new.created_by is distinct from old.created_by then
    raise exception 'who created a credential cannot be changed';
  end if;

  return new;
end;
$$;

comment on function app.guard_credential_write() is
  'Trigger: stops a signed-in person from claiming verification level 4 (only a source check by the server may) and records the real signed-in person in credentials.created_by.';

create trigger credentials_write_guard before insert or update on public.credentials
  for each row execute function app.guard_credential_write();

-- ---------------------------------------------------------------------------
-- 2. No default "everyone may run it" on the app schema's functions
-- ---------------------------------------------------------------------------

revoke execute on all functions in schema app from public, anon;
alter default privileges in schema app revoke execute on functions from public;

-- The helpers row-level security policies call while a person is signed in.
grant execute on function
  app.is_member(uuid),
  app.can_edit(uuid),
  app.is_owner(uuid),
  app.is_subject_self(uuid),
  app.has_self_in_company(uuid),
  app.is_linked_from_self(uuid)
to authenticated;
