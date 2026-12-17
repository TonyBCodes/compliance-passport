-- 20261222000000_guard_login_links_and_invite_limits.sql
--
-- WHAT THIS IS FOR
--   Two hardening steps from the security re-check of Dec 16, 2026 (US
--   Eastern), done at the owner's request after PR 16 ("add me as a staff
--   member"). Neither changes what the app's screens do today.
--
--   1. A signed-in person can link a record (e.g. a staff member) only to
--      THEIR OWN login, and only while the record is not linked to anyone.
--      Why: subjects.account_user_id is the link that lets a login see a
--      record's own documents ("My documents"). Before this, an owner or
--      admin could write any login's id into it straight through the
--      database API (not through our screens), which could:
--        - hand a stranger's account a view into this company's record, or
--        - take over a record a worker had already claimed, locking them
--          out of their own documents.
--      Our screens only ever link the person's own login (the invite claim
--      and "add me as a staff member"), so this only blocks hand-made
--      requests. Removing a link (setting it back to empty) stays allowed
--      for owners and admins, e.g. when a worker leaves.
--
--   2. A company can create at most 100 sign-in invites a day, at most 5
--      a day for any one record, and one signed-in person at most 100 a
--      day across all their companies (so making extra companies does not
--      get around the company limit).
--      Why: an emailed invite goes out from our own domain, and its subject
--      line carries the company name the company typed. Without a limit,
--      anyone who signs up could send an unlimited number of
--      Docredi-branded emails to any address, which is how phishing and
--      spam get started, and would hurt docredi.com's email reputation.
--      An invite row is always made before its email is sent, so capping
--      the rows caps the emails. The numbers are generous for real use
--      (a large company onboarding all its staff on one day).
--
-- Server code (the service role, no signed-in person) is not affected by
-- either trigger, the same rule as app.guard_credential_write.

-- ---------------------------------------------------------------------------
-- 1. Guard who a record's login link may point to
-- ---------------------------------------------------------------------------

-- app.guard_account_link — runs before every insert or update of a subject.
-- Takes the new row (and the old one on update); returns it unchanged, or
-- refuses with a plain-English error. Does nothing for server code.
create function app.guard_account_link() returns trigger
language plpgsql set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  before_link uuid := case when tg_op = 'UPDATE' then old.account_user_id else null end;
begin
  -- No signed-in person means our own server: trusted, left alone.
  if actor is null then
    return new;
  end if;

  -- Unchanged, or removed: always fine.
  if new.account_user_id is not distinct from before_link or new.account_user_id is null then
    return new;
  end if;

  -- A new link may only be to the person's own login...
  if new.account_user_id <> actor then
    raise exception 'a record can only be linked to your own login; send an invite to link someone else';
  end if;
  -- ...and only when nobody is linked yet, so a claimed record cannot be
  -- taken over (the person would lose access to their own documents).
  if before_link is not null then
    raise exception 'this record is already linked to another login';
  end if;

  return new;
end;
$$;

comment on function app.guard_account_link() is
  'Trigger: a signed-in person may set subjects.account_user_id only to their own login, and only on a record nobody is linked to yet. Removing a link is allowed. Server code is not affected.';

create trigger subjects_account_link_guard before insert or update of account_user_id on public.subjects
  for each row execute function app.guard_account_link();

-- ---------------------------------------------------------------------------
-- 2. Daily limits on sign-in invites
-- ---------------------------------------------------------------------------

-- app.limit_invites — runs before every new invite. Takes the new row;
-- returns it, or refuses when the company (100), the record (5) or the
-- signed-in person (100, across all their companies) has already had that
-- many invites in the last 24 hours. Server code is not
-- limited. Cancelled (deleted) invites no longer count, which is fine:
-- deleting needs owner or admin rights and sends nothing.
--
-- SECURITY DEFINER so the counts always see every invite of the company,
-- whatever row-level security would show the person (today owners and
-- admins see them all anyway). It only counts; it changes nothing.
create function app.limit_invites() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  actor         uuid := (select auth.uid());
  company_count integer;
  record_count  integer;
  person_count  integer;
begin
  if actor is null then
    return new;
  end if;

  select count(*) into company_count from public.subject_invites
  where company_id = new.company_id and created_at > now() - interval '24 hours';
  if company_count >= 100 then
    raise exception 'invite_limit: your company has sent 100 invites in the last 24 hours; please try again tomorrow';
  end if;

  select count(*) into record_count from public.subject_invites
  where subject_id = new.subject_id and created_at > now() - interval '24 hours';
  if record_count >= 5 then
    raise exception 'invite_limit: this person has had 5 invites in the last 24 hours; please try again tomorrow';
  end if;

  select count(*) into person_count from public.subject_invites
  where created_by = actor and created_at > now() - interval '24 hours';
  if person_count >= 100 then
    raise exception 'invite_limit: you have sent 100 invites in the last 24 hours; please try again tomorrow';
  end if;

  return new;
end;
$$;

comment on function app.limit_invites() is
  'Trigger: refuses a new sign-in invite when the company already made 100, the record 5, or the signed-in person 100 (all companies), in the last 24 hours. Stops the invite email being used to send spam or phishing from our domain. Server code is not limited.';

create trigger subject_invites_limit before insert on public.subject_invites
  for each row execute function app.limit_invites();

-- Trigger functions need no EXECUTE right to fire; keep the default off,
-- as 20261219000000 set up for the whole app schema.
revoke execute on function app.guard_account_link(), app.limit_invites() from public, anon, authenticated;
