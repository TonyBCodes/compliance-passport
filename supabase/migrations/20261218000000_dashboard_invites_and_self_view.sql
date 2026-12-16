-- =============================================================================
-- 20261218000000_dashboard_invites_and_self_view.sql
-- What the web dashboard needs on top of phases 1 and 2.
--
-- WHAT THIS FILE ADDS
--   subject_invites            one-time links an admin sends a worker so the
--                              worker can sign in and see their OWN records
--   claim_subject_invite()     the only way to use such a link: it ties the
--                              signed-in account to the worker's record
--   "see your own records", part 2
--                              phase 2 let a worker read their own subject,
--                              credentials, documents and statuses. To work
--                              out a status the app also needs the worker's
--                              events (hire date), links (which home), the
--                              home itself, the company's rule pack and the
--                              company name. These read-only policies add
--                              exactly those rows, and nothing else.
--   storage bucket "documents" private bucket for encrypted originals
--                              (only when a "storage" schema exists, so the
--                              test database, which has none, skips it)
--
-- WHY INVITE CODES ARE HASHED
--   The link carries a random code. We store only its SHA-256 fingerprint,
--   so someone who could read this table (an admin, a backup) still cannot
--   use a link. Codes last 7 days and work once.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- subject_invites: one-time sign-in links for workers
-- -----------------------------------------------------------------------------
create table public.subject_invites (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies (id) on delete cascade,
  subject_id  uuid not null,
  code_hash   text not null unique check (code_hash ~ '^[0-9a-f]{64}$'),
  created_by  uuid references auth.users (id) on delete set null,
  expires_at  timestamptz not null,
  claimed_by  uuid references auth.users (id) on delete set null,
  claimed_at  timestamptz,
  created_at  timestamptz not null default now(),
  foreign key (company_id, subject_id) references public.subjects (company_id, id) on delete cascade,
  check (expires_at > created_at),
  check ((claimed_by is null) = (claimed_at is null))
);
comment on table public.subject_invites is 'One-time links an owner or admin creates so a worker (or a truck operator) can sign in and see their own records. Only a fingerprint of the link''s code is stored, never the code itself.';
comment on column public.subject_invites.id is 'Unique id for the invite.';
comment on column public.subject_invites.company_id is 'The company that sent the invite. Row-level security uses it.';
comment on column public.subject_invites.subject_id is 'The record (usually a person) the invite links an account to.';
comment on column public.subject_invites.code_hash is 'SHA-256 fingerprint of the random code in the link, written as 64 hex characters. The code itself is shown once to the admin and never stored.';
comment on column public.subject_invites.created_by is 'The owner or admin who created the invite.';
comment on column public.subject_invites.expires_at is 'When the link stops working (7 days after it is made).';
comment on column public.subject_invites.claimed_by is 'The account that used the link. Empty until it is used.';
comment on column public.subject_invites.claimed_at is 'When the link was used. Empty until it is used. A link works only once.';
comment on column public.subject_invites.created_at is 'When the invite was created.';

create index subject_invites_subject_idx on public.subject_invites (company_id, subject_id, created_at desc);

create trigger audit_subject_invites after insert or update or delete on public.subject_invites
  for each row execute function app.write_audit();

alter table public.subject_invites enable row level security;
-- Owners and admins see and manage their company's invites. Nobody else
-- reads this table; workers use a link only through claim_subject_invite.
create policy invites_read   on public.subject_invites for select to authenticated using (app.can_edit(company_id));
create policy invites_insert on public.subject_invites for insert to authenticated
  with check (app.can_edit(company_id) and created_by = (select auth.uid()) and claimed_by is null);
create policy invites_delete on public.subject_invites for delete to authenticated using (app.can_edit(company_id));

grant select, insert, delete on public.subject_invites to authenticated;

-- -----------------------------------------------------------------------------
-- claim_subject_invite: use a link
-- -----------------------------------------------------------------------------
create function public.claim_subject_invite(invite_code text) returns uuid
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

  -- Look the code up by its fingerprint. "for update" stops two people
  -- using the same link at the same moment.
  select * into inv from public.subject_invites
  where code_hash = encode(sha256(convert_to(invite_code, 'UTF8')), 'hex')
  for update;

  if not found or inv.claimed_at is not null or inv.expires_at <= now() then
    -- One message for all three cases, so the answer gives nothing away.
    raise exception 'this invite link is not valid, was already used, or has expired';
  end if;

  select account_user_id into linked from public.subjects where id = inv.subject_id and archived_at is null;
  if not found then
    raise exception 'this invite link is not valid, was already used, or has expired';
  end if;
  if linked is not null and linked <> me then
    raise exception 'this record is already linked to another account';
  end if;

  update public.subjects set account_user_id = me where id = inv.subject_id;
  update public.subject_invites set claimed_by = me, claimed_at = now() where id = inv.id;
  return inv.subject_id;
end;
$$;
comment on function public.claim_subject_invite(text) is 'Uses a one-time invite code: links the signed-in account to the invited worker''s record so they can see their own documents and statuses. Refuses expired, used or unknown codes with one vague message.';
revoke all on function public.claim_subject_invite(text) from public, anon;
grant execute on function public.claim_subject_invite(text) to authenticated;

-- -----------------------------------------------------------------------------
-- "See your own records", part 2 (read-only)
-- -----------------------------------------------------------------------------

-- True when the signed-in user is linked to a live subject in this company.
create function app.has_self_in_company(target_company uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.subjects s
    where s.company_id = target_company
      and s.account_user_id = (select auth.uid())
      and s.archived_at is null
  );
$$;
comment on function app.has_self_in_company(uuid) is 'True when the signed-in user is linked to a live (not archived) subject in the given company. Lets a worker read the company name and its rule pack choice.';

-- True when the target subject is one the signed-in user's own subject
-- links to (for example the home they work at).
create function app.is_linked_from_self(target_subject uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.subject_links l
    join public.subjects s on s.id = l.from_subject_id
    where l.to_subject_id = target_subject
      and s.account_user_id = (select auth.uid())
      and s.archived_at is null
  );
$$;
comment on function app.is_linked_from_self(uuid) is 'True when the signed-in user''s own subject links to the given subject (e.g. the home they work at). Used so a worker''s statuses can take the home into account.';

grant execute on function app.has_self_in_company(uuid), app.is_linked_from_self(uuid) to authenticated;

create policy companies_self_read     on public.companies          for select to authenticated using (app.has_self_in_company(id));
create policy company_packs_self_read on public.company_rule_packs for select to authenticated using (app.has_self_in_company(company_id));
create policy events_self_read        on public.subject_events     for select to authenticated using (app.is_subject_self(subject_id));
create policy links_self_read         on public.subject_links      for select to authenticated using (app.is_subject_self(from_subject_id));
create policy subjects_linked_read    on public.subjects           for select to authenticated using (app.is_linked_from_self(id));

-- -----------------------------------------------------------------------------
-- Storage bucket for encrypted originals (see the note at the end of the
-- phase 2 migration). Private; no policies for signed-in users, so only the
-- server (service role) can read or write files. Skipped where there is no
-- storage schema (the PGlite test database).
-- -----------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('documents', 'documents', false, 11534336, array['application/octet-stream'])
    on conflict (id) do update
      set public = false,
          file_size_limit = excluded.file_size_limit,
          allowed_mime_types = excluded.allowed_mime_types;
  end if;
end;
$$;
