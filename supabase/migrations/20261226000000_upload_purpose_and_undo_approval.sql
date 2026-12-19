-- =============================================================================
-- 20261226000000_upload_purpose_and_undo_approval.sql
-- Three upload improvements the owner asked for (Fri Dec 18, 2026 ~9:33 PM ET):
--
-- 1. "WHAT IS THIS FOR?" WHEN UPLOADING
--   The person uploading (a staff member, or an owner/admin) can now say
--   which requirement the document is meant for, e.g. "CPR". It is only a
--   hint: the upload still waits for a person to approve it, and the
--   reviewer can still choose something else. Stored in
--   documents.intended_credential_type. The app checks it is one of the
--   rule pack's own credential types before saving it.
--
-- 2. AN AI "FIRST CHECK" AGAINST THAT PURPOSE
--   Because we now know what the document is supposed to be, the AI date
--   reader is also asked "does this document look like that?" Its answer
--   (yes / no / unsure) goes in document_extractions.matches_expected.
--   Like everything the AI says, it is a suggestion shown to the reviewer;
--   it can never approve or reject anything (the guard below still refuses
--   any decision made without a signed-in person).
--
-- 3. UNDO AN APPROVAL, OR MOVE IT TO ANOTHER REQUIREMENT
--   A reviewer who approved by mistake can now:
--     a) UNDO it: the upload goes back to the review queue. Its credential
--        is marked "rejected", so it stops counting straight away (the
--        engine ignores rejected credentials). The credential row is kept
--        for the audit trail; nothing is deleted.
--     b) CHANGE what it counts as (another requirement, or fixed dates):
--        a new verified credential is created and the upload points at it;
--        the old credential is marked "rejected" in the same step.
--   The database itself does the "mark the old credential rejected" part
--   (in app.guard_document_review below), so an approved upload can never
--   end up with two credentials that both count, whatever the app does.
--   Only a signed-in owner/admin can do either; the server and the AI
--   worker cannot (same rule as approving).
--
--   An upload sent back to the queue gets a fresh 30 days before the
--   "nobody reviewed it" clean-up deletes it, counted from
--   documents.returned_to_review_at instead of when it was first uploaded.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- New columns
-- -----------------------------------------------------------------------------
alter table public.documents
  add column intended_credential_type text
    check (intended_credential_type is null or intended_credential_type ~ '^[a-z0-9][a-z0-9._-]*$'),
  add column returned_to_review_at timestamptz;

comment on column public.documents.intended_credential_type is
  'What the uploader said this document is for: a rule pack credential type, e.g. mi-afc.dcs.cpr. Empty when they did not say. Only a hint for the AI first check and the reviewer; the upload still needs a person''s approval and the reviewer may choose another type.';
comment on column public.documents.returned_to_review_at is
  'When a reviewer last undid this upload''s approval and sent it back to the review queue. The 30-day "nobody reviewed it" clean-up counts from this instead of created_at. Empty if that never happened.';

alter table public.document_extractions
  add column matches_expected text
    check (matches_expected is null or matches_expected in ('yes', 'no', 'unsure'));

comment on column public.document_extractions.matches_expected is
  'The AI first check: does the document look like what the uploader said it was for (documents.intended_credential_type)? yes, no or unsure. Empty when the uploader did not say, or the AI could not read it. A suggestion for the reviewer only.';

-- -----------------------------------------------------------------------------
-- The review guard, now also covering "undo" and "change what it counts as"
-- -----------------------------------------------------------------------------
-- app.guard_document_review — runs before every update on documents.
-- Takes the old and new row. Returns the new row (with reviewed_at and
-- the other bookkeeping filled in), or refuses with a plain-English error.
--
-- The rules, in order:
--   A. Approve or reject: only a signed-in person, only an upload awaiting
--      review, and reviewed_by must be that person. (unchanged)
--   B. Undo an approval (verified -> awaiting_review): only a signed-in
--      person. The credential it created is marked rejected so it stops
--      counting, and the decision fields are cleared.
--   C. Change what an approved upload counts as (credential_id changes
--      while it stays verified): only a signed-in person; the new
--      credential must be a verified one for the same subject; the old one
--      is marked rejected.
--   D. People may not move an upload into any other status, and the
--      server may not move an approved upload anywhere.
create or replace function app.guard_document_review() returns trigger
language plpgsql set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  replacement record;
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
  end if;

  -- C. Change what an approved upload counts as.
  if old.status = 'verified' and new.status = 'verified' and new.credential_id is distinct from old.credential_id then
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
  'Trigger function: only a signed-in person can approve or reject an upload awaiting review, undo an approval (its credential is marked rejected and the upload goes back to the queue), or change which credential an approved upload counts as (the old credential is marked rejected). Keeps the AI worker and the server from ever deciding, and keeps one counting credential per upload.';
