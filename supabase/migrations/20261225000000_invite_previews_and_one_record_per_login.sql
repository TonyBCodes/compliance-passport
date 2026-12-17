-- =============================================================================
-- 20261225000000_invite_previews_and_one_record_per_login.sql
-- Lets an invite link say who it is for BEFORE anyone accepts it.
--
-- WHY (owner's report, Wed Dec 16, 2026 ~10:57 PM ET)
--   The owner, logged in as themself, opened a staff invite link on the
--   same computer. The link quietly used the login that was already open,
--   so the owner's own login got linked to the staff record. From now on,
--   a link opened while someone is logged in shows a "check this invite"
--   page: "You are logged in as X. This invite is from <company> for
--   <person>. Continue as X, or log out and use another account." These
--   two functions give that page what it needs, and nothing more.
--
-- WHAT THEY SHOW, AND TO WHOM
--   Only someone signed in who holds the link's code. Codes are 24 random
--   bytes, so they cannot be guessed. A used, expired or unknown code
--   returns no row at all, so the answer gives nothing away.
--     preview_subject_invite  the company's name and the staff record's
--                             name (both already in the invite email)
--     preview_company_invite  the company's name, the role, and the
--                             invited email with most of the name part
--                             hidden ("o***@example.com"), so the person
--                             can tell which of their accounts to use
--                             without the link revealing a full address
-- Nothing is changed by either function.
--
-- ONE STAFF RECORD PER LOGIN PER COMPANY (same report)
--   The same test left the owner's login linked to TWO staff records, so
--   "My documents" listed both people. Now:
--     - a unique index allows at most one current (not archived) record
--       per login in each company, whatever code path tries to link it;
--     - claim_subject_invite refuses, with a plain message, a login that
--       is already linked to another current record in that company;
--     - preview_subject_invite says so up front (already_linked), so the
--       "check this invite" page can tell them before they press anything.
--   If the live database already has such a double link, this migration
--   stops with a message instead of guessing which link is wrong: unlink
--   the wrong one first ("Unlink this login" on the staff record).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- One current staff record per login per company
-- -----------------------------------------------------------------------------
do $$
begin
  if exists (
    select 1 from public.subjects
    where account_user_id is not null and archived_at is null
    group by company_id, account_user_id having count(*) > 1
  ) then
    raise exception 'A login is linked to more than one current record in the same company. Unlink the wrong one ("Unlink this login" on the staff record), then run this migration again.';
  end if;
end;
$$;

create unique index subjects_one_record_per_login on public.subjects (company_id, account_user_id)
  where account_user_id is not null and archived_at is null;
comment on index public.subjects_one_record_per_login is
  'A login can be linked to at most one current (not archived) record in each company, so "My documents" never mixes two people.';

-- claim_subject_invite — same as 20261218000000, plus one check: refuses a
-- login that is already linked to a different current record in the
-- invite's company (the unique index above would refuse too, but with a
-- message nobody could understand).
create or replace function public.claim_subject_invite(invite_code text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  me     uuid := (select auth.uid());
  inv    public.subject_invites%rowtype;
  linked uuid;
begin
  if me is null then
    raise exception 'sign in first';
  end if;
  if invite_code is null or length(invite_code) < 20 or length(invite_code) > 200 then
    raise exception 'this invite link is not valid';
  end if;

  select * into inv from public.subject_invites
  where code_hash = encode(sha256(convert_to(invite_code, 'UTF8')), 'hex')
  for update;

  if not found or inv.claimed_at is not null or inv.expires_at <= now() then
    raise exception 'this invite link is not valid, was already used, or has expired';
  end if;

  select account_user_id into linked from public.subjects where id = inv.subject_id and archived_at is null;
  if not found then
    raise exception 'this invite link is not valid, was already used, or has expired';
  end if;
  if linked is not null and linked <> me then
    raise exception 'this record is already linked to another account';
  end if;

  -- New: one current record per login per company.
  if exists (
    select 1 from public.subjects s
    where s.company_id = inv.company_id and s.account_user_id = me
      and s.archived_at is null and s.id <> inv.subject_id
  ) then
    raise exception 'already_linked: your login is already linked to another person''s record in this company; log out and use the invited person''s own account';
  end if;

  update public.subjects set account_user_id = me where id = inv.subject_id;
  update public.subject_invites set claimed_by = me, claimed_at = now() where id = inv.id;
  return inv.subject_id;
end;
$$;
comment on function public.claim_subject_invite(text) is 'Uses a one-time invite code: links the signed-in account to the invited worker''s record so they can see their own documents and statuses. Refuses expired, used or unknown codes with one vague message, and refuses a login already linked to another current record in the same company.';

-- preview_subject_invite — takes a staff invite code; returns one row
-- (company_name, person_name, already_linked) while the code is unused, unexpired and its
-- record is current, otherwise no rows.
create function public.preview_subject_invite(invite_code text)
returns table (company_name text, person_name text, already_linked boolean)
language sql stable security definer set search_path = '' as $$
  select c.name, s.display_name,
    -- True when this login is already linked to a different current record
    -- in the same company: accepting would be refused.
    exists (
      select 1 from public.subjects o
      where o.company_id = i.company_id and o.account_user_id = (select auth.uid())
        and o.archived_at is null and o.id <> s.id
    )
  from public.subject_invites i
  join public.subjects s on s.id = i.subject_id and s.archived_at is null
  join public.companies c on c.id = i.company_id
  where (select auth.uid()) is not null
    and invite_code is not null and length(invite_code) between 20 and 200
    and i.code_hash = encode(sha256(convert_to(invite_code, 'UTF8')), 'hex')
    and i.claimed_at is null
    and i.expires_at > now();
$$;
comment on function public.preview_subject_invite(text) is
  'For the "check this invite" page of a staff invite link: the company name, the staff record''s name and whether this login is already linked to another record there, only for a signed-in person holding a live code. Changes nothing.';

-- preview_company_invite — takes a team invite code; returns one row
-- (company_name, role, email_hint) while the code is unused and unexpired,
-- otherwise no rows. email_hint keeps the first letter of the name part
-- and the whole domain: "office@maple.example" -> "o***@maple.example".
create function public.preview_company_invite(invite_code text)
returns table (company_name text, role text, email_hint text)
language sql stable security definer set search_path = '' as $$
  select c.name, i.role, left(i.email, 1) || '***' || substr(i.email, strpos(i.email, '@'))
  from public.company_invites i
  join public.companies c on c.id = i.company_id
  where (select auth.uid()) is not null
    and invite_code is not null and length(invite_code) between 20 and 200
    and i.code_hash = encode(sha256(convert_to(invite_code, 'UTF8')), 'hex')
    and i.accepted_at is null
    and i.expires_at > now();
$$;
comment on function public.preview_company_invite(text) is
  'For the "check this invite" page of a team invite link: the company name, the role, and the invited email with most of its name part hidden, only for a signed-in person holding a live code. Changes nothing.';

-- Signed-in people only; never signed-out visitors.
revoke all on function public.preview_subject_invite(text), public.preview_company_invite(text) from public, anon;
grant execute on function public.preview_subject_invite(text), public.preview_company_invite(text) to authenticated;
