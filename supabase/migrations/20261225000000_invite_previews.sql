-- =============================================================================
-- 20261225000000_invite_previews.sql
-- Lets an invite link say who it is for BEFORE anyone accepts it.
--
-- WHY (owner's report, Wed Dec 16, 2026 ~10:57 PM ET)
--   The owner, logged in as themself, opened a staff invite link on the
--   same computer. The link quietly used the login that was already open,
--   so the owner's own login got linked to the staff record. From now on,
--   a link opened while someone is logged in shows a "check this first"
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
-- =============================================================================

-- preview_subject_invite — takes a staff invite code; returns one row
-- (company_name, person_name) while the code is unused, unexpired and its
-- record is current, otherwise no rows.
create function public.preview_subject_invite(invite_code text)
returns table (company_name text, person_name text)
language sql stable security definer set search_path = '' as $$
  select c.name, s.display_name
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
  'For the "check this first" page of a staff invite link: the company name and the staff record''s name, only for a signed-in person holding a live code. Changes nothing.';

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
  'For the "check this first" page of a team invite link: the company name, the role, and the invited email with most of its name part hidden, only for a signed-in person holding a live code. Changes nothing.';

-- Signed-in people only; never signed-out visitors.
revoke all on function public.preview_subject_invite(text), public.preview_company_invite(text) from public, anon;
grant execute on function public.preview_subject_invite(text), public.preview_company_invite(text) to authenticated;
