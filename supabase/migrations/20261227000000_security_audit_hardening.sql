-- 20261227000000_security_audit_hardening.sql
--
-- WHAT THIS IS FOR
--   Database fixes from the full security audit of Fri Dec 18, 2026
--   (US Eastern). The first two close gaps an owner or admin could use from
--   their own browser by calling the database directly, skipping our app.
--
--   1. THE REVIEW RECORD CAN'T BE REWRITTEN AFTER THE FACT.
--      Before: once an upload was approved, an admin could quietly change
--      "who approved it" (reviewed_by) to someone else, edit the review
--      note, or (on an upload still waiting) attach it to any credential
--      in the company. An approval could also point at a credential for a
--      DIFFERENT staff member. For a compliance product, "who checked this
--      document" must be trustworthy, so these now only change as part of
--      a real decision (approve, reject, undo, or "change what it counts
--      as"), always naming the signed-in person.
--
--   2. INVITE EMAILS COUNT TOWARDS THE DAILY EMAIL CAPS.
--      Before: reminder and "please confirm" emails were capped (4 per
--      address a day across all companies, 300 per company), but staff
--      and team INVITE emails were not. Anyone can sign up for free, so a
--      stranger could use invites to send up to 100 emails a day per
--      company from docredi.com, which would hurt our sending reputation
--      and could annoy or phish real people. Invites now use the same
--      counter, with their own cap of 50 invite emails per company a day,
--      and are never sent to an address that asked that company to stop.
--      (If the cap is reached, the app shows the invite link to copy
--      instead, so nobody is stuck.)
--
--   3. An index so the app's new daily upload limit can count quickly.

-- -----------------------------------------------------------------------------
-- 1. The review guard: decisions only, never quiet edits
-- -----------------------------------------------------------------------------
-- app.guard_document_review — runs before every update on documents.
-- Takes the old and new row. Returns the new row (with reviewed_at and
-- the other bookkeeping filled in), or refuses with a plain-English error.
--
-- The rules, in order (A to D are unchanged from 20261226000000 except
-- where marked NEW):
--   A. Approve or reject: only a signed-in person, only an upload awaiting
--      review, and reviewed_by must be that person. NEW: an approval must
--      point at a verified credential for the SAME person or place.
--   B. Undo an approval (verified -> awaiting_review): only a signed-in
--      person. The credential it created is marked rejected so it stops
--      counting, and the decision fields are cleared.
--   C. Change what an approved upload counts as (credential_id changes
--      while it stays verified): only a signed-in person; the new
--      credential must be a verified one for the same subject; the old one
--      is marked rejected.
--   D. People may not move an upload into any other status, and the
--      server may not move an approved upload anywhere.
--   E. NEW: outside A, B and C, a signed-in person may not change who
--      reviewed an upload, its review note, or which credential it counts
--      as. (The server, with no signed-in person, is unaffected: it only
--      does housekeeping like deleting originals.)
create or replace function app.guard_document_review() returns trigger
language plpgsql set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  replacement record;
  -- True when this update is case C ("change what it counts as").
  is_change boolean := old.status = 'verified' and new.status = 'verified'
                       and new.credential_id is distinct from old.credential_id;
begin
  if new.status is distinct from old.status and new.status in ('verified', 'rejected') then
    -- A. Approve or reject.
    -- The server and the AI worker have no signed-in user, so actor is null.
    if actor is null then
      raise exception 'only a signed-in person can verify or reject an upload';
    end if;
    -- Only a pending upload can be decided, and only once.
    if old.status <> 'awaiting_review' then
      raise exception 'only an upload awaiting review can be verified or rejected (it is %)', old.status;
    end if;
    -- The record must say truthfully who decided.
    if new.reviewed_by is distinct from actor then
      raise exception 'reviewed_by must be the signed-in person making the decision';
    end if;
    -- NEW: an approval must count as a verified credential for the same
    -- person or place the upload is about, never someone else's.
    if new.status = 'verified' then
      select id, subject_id, review_status into replacement
        from public.credentials
        where id = new.credential_id and company_id = new.company_id;
      if replacement.id is null or replacement.subject_id <> new.subject_id or replacement.review_status <> 'verified' then
        raise exception 'an approved upload can only point at a verified credential for the same person or place';
      end if;
    end if;
    new.reviewed_at := now();

  elsif old.status = 'verified' and new.status = 'awaiting_review' then
    -- B. Undo an approval.
    if actor is null then
      raise exception 'only a signed-in person can undo an approval';
    end if;
    -- Stop the credential counting. It runs as the signed-in person, so
    -- row-level security still applies (owners/admins of this company).
    if old.credential_id is not null then
      update public.credentials set review_status = 'rejected'
        where id = old.credential_id and company_id = old.company_id;
    end if;
    -- Back to a clean "waiting for review" state. Who undid it, and when,
    -- is in audit_log (write_audit records the signed-in person).
    new.credential_id := null;
    new.reviewed_by := null;
    new.reviewed_at := null;
    new.retention_rule := null;
    new.retain_until := null;
    new.returned_to_review_at := now();

  elsif new.status is distinct from old.status then
    -- D. Any other move.
    if actor is not null then
      raise exception 'people can only verify or reject uploads, or undo an approval';
    end if;
    if old.status = 'verified' then
      raise exception 'only a signed-in person can undo an approval';
    end if;

  elsif actor is not null and not is_change then
    -- E. NEW: the status is not changing and this is not case C, so a
    -- person is trying to edit the record of a decision without making
    -- one. Refuse, so "who approved this, and as what" stays true.
    if new.reviewed_by is distinct from old.reviewed_by
       or new.credential_id is distinct from old.credential_id
       or new.review_note is distinct from old.review_note then
      raise exception 'who reviewed an upload, its note and what it counts as can only change by approving, rejecting, undoing, or changing what it counts as';
    end if;
  end if;

  -- C. Change what an approved upload counts as.
  if is_change then
    if actor is null then
      raise exception 'only a signed-in person can change what an approved upload counts as';
    end if;
    select id, subject_id, review_status into replacement
      from public.credentials
      where id = new.credential_id and company_id = new.company_id;
    if replacement.id is null or replacement.subject_id <> new.subject_id or replacement.review_status <> 'verified' then
      raise exception 'an approved upload can only point at a verified credential for the same person or place';
    end if;
    if new.reviewed_by is distinct from actor then
      raise exception 'reviewed_by must be the signed-in person making the change';
    end if;
    if old.credential_id is not null then
      update public.credentials set review_status = 'rejected'
        where id = old.credential_id and company_id = old.company_id;
    end if;
    new.reviewed_at := now();
  end if;

  return new;
end;
$$;

comment on function app.guard_document_review() is
  'Trigger function: only a signed-in person can approve or reject an upload awaiting review (an approval must point at a verified credential for the same person or place), undo an approval (its credential is marked rejected and the upload goes back to the queue), or change which credential an approved upload counts as (the old credential is marked rejected). Who reviewed an upload, its note and its credential can change only through one of those decisions. Keeps the AI worker and the server from ever deciding, and keeps one counting credential per upload.';

-- -----------------------------------------------------------------------------
-- 2. Invite emails share the daily email caps
-- -----------------------------------------------------------------------------

-- Allow the new kind of counted email.
alter table public.email_sends drop constraint email_sends_kind_check;
alter table public.email_sends add constraint email_sends_kind_check
  check (kind in ('reminder', 'contact_confirm', 'invite'));

comment on column public.email_sends.kind is
  'What kind of email it was: reminder (the daily reminder email), contact_confirm (a "please confirm this address" email) or invite (a staff or team sign-in invite).';

-- public.reserve_email_send — asks "may we send this email now?" and, if
-- yes, counts it straight away.
--
-- Takes: the company, the address, and the kind ('reminder',
-- 'contact_confirm' or 'invite').
-- Returns one word:
--   ok                     counted; go ahead and send
--   stopped                the address asked this company to stop
--   address_limit          this address had 4 of our emails in 24 hours
--   company_limit          this company sent 300 emails in 24 hours
--   confirm_address_limit  this address had 2 "please confirm" emails in 24 hours
--   confirm_company_limit  this company sent 25 "please confirm" emails in 24 hours
--   invite_company_limit   NEW: this company sent 50 invite emails in 24 hours
--
-- WHY 50 INVITES A DAY
--   A new company might invite all its staff on day one. 50 covers a
--   company with dozens of staff (the rest can go the next day, or as a
--   copied link). The 4-per-address limit across all companies still
--   applies, so making extra companies does not help a spammer reach the
--   same person more often.
--
-- A lock on the address fingerprint makes two senders at the same moment
-- take turns, so they cannot both slip under a limit.
create or replace function public.reserve_email_send(p_company_id uuid, p_address text, p_kind text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  fp text := app.email_fingerprint(p_address);
  since timestamptz := now() - interval '24 hours';
begin
  if p_kind not in ('reminder', 'contact_confirm', 'invite') then
    raise exception 'unknown email kind';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(fp, 0));

  -- Old counts are no longer needed: tidy them up as we go.
  delete from public.email_sends where created_at < now() - interval '30 days';

  if exists (select 1 from public.email_suppressions where company_id = p_company_id and address_hash = fp) then
    return 'stopped';
  end if;
  if (select count(*) from public.email_sends where address_hash = fp and created_at > since) >= 4 then
    return 'address_limit';
  end if;
  if (select count(*) from public.email_sends where company_id = p_company_id and created_at > since) >= 300 then
    return 'company_limit';
  end if;
  if p_kind = 'contact_confirm' then
    if (select count(*) from public.email_sends where address_hash = fp and kind = 'contact_confirm' and created_at > since) >= 2 then
      return 'confirm_address_limit';
    end if;
    if (select count(*) from public.email_sends where company_id = p_company_id and kind = 'contact_confirm' and created_at > since) >= 25 then
      return 'confirm_company_limit';
    end if;
  end if;
  if p_kind = 'invite' then
    if (select count(*) from public.email_sends where company_id = p_company_id and kind = 'invite' and created_at > since) >= 50 then
      return 'invite_company_limit';
    end if;
  end if;

  insert into public.email_sends (company_id, address_hash, kind) values (p_company_id, fp, p_kind);
  return 'ok';
end;
$$;

comment on function public.reserve_email_send(uuid, text, text) is
  'Server only. Checks the daily caps (4 per address across all companies, 300 per company; for confirmation emails 2 per address and 25 per company; for invite emails 50 per company) and the stop list; if the email may go, counts it and returns ok, otherwise returns the reason.';

-- "create or replace" keeps the existing rights, but say them again so this
-- file alone shows who may call it: our server only.
revoke execute on function public.reserve_email_send(uuid, text, text) from public, anon, authenticated;
grant execute on function public.reserve_email_send(uuid, text, text) to service_role;

-- -----------------------------------------------------------------------------
-- 3. Fast counts for the daily upload limits
-- -----------------------------------------------------------------------------
-- The app now refuses more than 40 uploads per login, and 400 per company,
-- in 24 hours (web/src/lib/upload-limits.ts), because each upload costs a
-- virus scan and an AI reading. Counting "this login's uploads since
-- yesterday" needs this index to stay quick as the table grows. (The
-- per-company count already uses documents_subject_idx.)
create index documents_uploader_idx on public.documents (uploaded_by, created_at desc) where uploaded_by is not null;

comment on index public.documents_uploader_idx is
  'Speeds up counting one login''s uploads in the last 24 hours, for the daily upload limit.';
