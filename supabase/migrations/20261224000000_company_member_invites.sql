-- =============================================================================
-- 20261224000000_company_member_invites.sql
-- Owners invite office staff into their company as admins or viewers.
--
-- WHAT THIS FILE ADDS
--   company_invites             one-time links an owner sends to bring
--                               someone into the company as an admin (can
--                               add and change records) or a viewer (read
--                               only). Only the link code's fingerprint is
--                               stored, like subject_invites.
--   accept_company_invite()     the ONLY way a signed-in person joins an
--                               existing company. It checks the link, and
--                               that the person is logged in with the email
--                               address the invite was sent to.
--   list_company_members()      lets an owner see who is in their company,
--                               with each person's email (emails live in
--                               Supabase Auth, which the API cannot read).
--   app.limit_company_invites   daily caps, so the invite email cannot be
--                               used to send spam from our domain.
--   app.limit_invites (fixed)   staff invite caps now count from the audit
--                               log, so cancelling invites cannot reset them
--   app.guard_member_change     owners may switch people between admin and
--                               viewer, or remove them, but cannot make a
--                               new owner or remove/demote an owner (which
--                               could lock a company out of itself).
--
-- WHAT THIS FILE CLOSES (security review, Dec 16, 2026 US Eastern)
--   Until now an owner could write ANY login's id straight into
--   company_members through the database API (not through our screens).
--   That would hand a stranger's account a view of the company's data
--   without the stranger ever agreeing, and could also be used to make a
--   login look like it belongs to a company it never joined. The owner
--   chose (Dec 16, 2026 ~9:18 PM ET): adding people means an invite link
--   they must accept. So signed-in people lose the right to INSERT into
--   company_members at all, and may UPDATE only the role column. New rows
--   come only from create_company (you become owner of the company you
--   make) and accept_company_invite (you join a company you were invited
--   to). Both run as the database owner ("security definer"), so they are
--   not blocked by the missing right.
--
-- ONE COMPANY PER LOGIN, FOR NOW
--   create_company now refuses a login that already belongs to a company.
--   Office staff should be invited into the existing company rather than
--   making a second one (owner's direction, Dec 16, 2026 ET: "someone
--   already in a company shouldn't see create-company"). The app hides the
--   form too; this is the lock behind it.
--
-- WHY THE EMAIL MUST MATCH
--   The owner can email the link or copy it to send another way (text,
--   chat). Either way the link might be forwarded or seen by someone else.
--   Requiring the accepting login's confirmed email to equal the address
--   the owner typed means a leaked link is useless to anyone else.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- company_invites
-- -----------------------------------------------------------------------------
create table public.company_invites (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies (id) on delete cascade,
  email       text not null check (
                email = lower(btrim(email))
                and length(email) between 3 and 254
                and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
              ),
  role        text not null check (role in ('admin', 'viewer')),
  code_hash   text not null unique check (code_hash ~ '^[0-9a-f]{64}$'),
  created_by  uuid references auth.users (id) on delete set null,
  expires_at  timestamptz not null,
  accepted_by uuid references auth.users (id) on delete set null,
  accepted_at timestamptz,
  created_at  timestamptz not null default now(),
  check (expires_at > created_at),
  check ((accepted_by is null) = (accepted_at is null))
);
comment on table public.company_invites is 'One-time links a company owner sends so someone can join the company as an admin or a viewer. The person must log in with the invited email address to accept. Only a fingerprint of the link''s code is stored, never the code itself.';
comment on column public.company_invites.id is 'Unique id for the invite.';
comment on column public.company_invites.company_id is 'The company the person is invited into. Row-level security uses it.';
comment on column public.company_invites.email is 'The email address the owner invited, in lower case. Only a login with this confirmed email can accept the invite.';
comment on column public.company_invites.role is 'What the person will be able to do once they accept: admin = add and change records; viewer = read only. Owners cannot be invited.';
comment on column public.company_invites.code_hash is 'SHA-256 fingerprint of the random code in the link, written as 64 hex characters. The code itself is shown or emailed once and never stored.';
comment on column public.company_invites.created_by is 'The owner who created the invite.';
comment on column public.company_invites.expires_at is 'When the link stops working (7 days after it is made).';
comment on column public.company_invites.accepted_by is 'The login that accepted the invite. Empty until it is accepted.';
comment on column public.company_invites.accepted_at is 'When the invite was accepted. Empty until then. A link works only once.';
comment on column public.company_invites.created_at is 'When the invite was created.';

create index company_invites_company_idx on public.company_invites (company_id, created_at desc);
create index company_invites_creator_idx on public.company_invites (created_by, created_at desc);

create trigger audit_company_invites after insert or update or delete on public.company_invites
  for each row execute function app.write_audit();

alter table public.company_invites enable row level security;
-- Only owners manage who is in the company, so only owners see, make and
-- cancel these invites. The invited person never reads this table; they
-- use the link only through accept_company_invite.
create policy company_invites_read   on public.company_invites for select to authenticated using (app.is_owner(company_id));
create policy company_invites_insert on public.company_invites for insert to authenticated
  with check (app.is_owner(company_id) and created_by = (select auth.uid()) and accepted_by is null and accepted_at is null);
create policy company_invites_delete on public.company_invites for delete to authenticated using (app.is_owner(company_id));

-- Supabase gives new tables every right by default; take them all back and
-- give only what the policies above need. No UPDATE: an invite is made,
-- accepted (by the function below) or cancelled, never edited.
revoke all on public.company_invites from anon, authenticated;
grant select, insert, delete on public.company_invites to authenticated;

-- -----------------------------------------------------------------------------
-- Daily limits on member invites
-- -----------------------------------------------------------------------------

-- WHY THE COUNTS COME FROM THE AUDIT LOG
--   An owner may cancel (delete) an invite. If the caps counted the
--   invites table itself, "make, cancel, make again" would never hit a
--   cap, and could send unlimited emails. Every invite ever made is
--   written to audit_log by a trigger, and audit_log can never be changed
--   or deleted, so counting there cannot be undone by cancelling. (The
--   same gap existed for staff invites; app.limit_invites is fixed the
--   same way further down.)

-- app.limit_company_invites — runs before every new member invite. Takes
-- the new row; returns it, or refuses when, in the last 24 hours, the
-- company already made 20, the signed-in person 20 (across all their
-- companies), or the company 3 to this same address. Server code is not
-- limited. Why: the email goes out from our domain with the company name
-- the company typed in its subject line; see 20261222000000 for the same
-- reasoning on staff invites. Office teams are small, so the numbers are
-- lower than for staff invites.
--
-- SECURITY DEFINER so it can read audit_log whatever row-level security
-- would show. It only counts; it changes nothing.
create function app.limit_company_invites() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  n     integer;
begin
  if actor is null then
    return new;
  end if;

  select count(*) into n from public.audit_log a
  where a.table_name = 'company_invites' and a.action = 'insert'
    and a.company_id = new.company_id and a.changed_at > now() - interval '24 hours';
  if n >= 20 then
    raise exception 'invite_limit: your company has sent 20 team invites in the last 24 hours; please try again tomorrow';
  end if;

  select count(*) into n from public.audit_log a
  where a.table_name = 'company_invites' and a.action = 'insert'
    and a.actor_user_id = actor and a.changed_at > now() - interval '24 hours';
  if n >= 20 then
    raise exception 'invite_limit: you have sent 20 team invites in the last 24 hours; please try again tomorrow';
  end if;

  select count(*) into n from public.audit_log a
  where a.table_name = 'company_invites' and a.action = 'insert'
    and a.company_id = new.company_id and a.new_values ->> 'email' = new.email
    and a.changed_at > now() - interval '24 hours';
  if n >= 3 then
    raise exception 'invite_limit: this address has had 3 invites in the last 24 hours; please try again tomorrow';
  end if;

  return new;
end;
$$;
comment on function app.limit_company_invites() is
  'Trigger: refuses a new team invite when, in the last 24 hours, the company made 20, the signed-in person 20 (all companies), or the company 3 to the same address. Counts from the append-only audit log, so cancelling invites does not reset the count. Stops the invite email being used for spam or phishing from our domain. Server code is not limited.';

create trigger company_invites_limit before insert on public.company_invites
  for each row execute function app.limit_company_invites();

-- -----------------------------------------------------------------------------
-- accept_company_invite: use a team invite link
-- -----------------------------------------------------------------------------

-- Takes the code from the link. Returns the company id the person joined.
-- Refuses unknown, used or expired codes with one vague message (so the
-- answer gives nothing away), and refuses a login whose confirmed email is
-- not the invited one (without using the invite up, so the right person
-- can still accept it).
create function public.accept_company_invite(invite_code text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  me        uuid := (select auth.uid());
  inv       public.company_invites%rowtype;
  my_email  text;
  confirmed timestamptz;
begin
  if me is null then
    raise exception 'sign in first';
  end if;
  if invite_code is null or length(invite_code) < 20 or length(invite_code) > 200 then
    raise exception 'this invite link is not valid, was already used, or has expired';
  end if;

  -- Look the code up by its fingerprint. "for update" stops two people
  -- using the same link at the same moment.
  select * into inv from public.company_invites
  where code_hash = encode(sha256(convert_to(invite_code, 'UTF8')), 'hex')
  for update;
  if not found or inv.accepted_at is not null or inv.expires_at <= now() then
    raise exception 'this invite link is not valid, was already used, or has expired';
  end if;

  -- The login must have the invited address, and must have proved it owns
  -- that address (clicked the sign-up confirmation email).
  select lower(btrim(u.email)), u.email_confirmed_at into my_email, confirmed
  from auth.users u where u.id = me;
  if my_email is distinct from inv.email or confirmed is null then
    raise exception 'wrong_email: this invite was sent to a different email address; log in with that address to accept it';
  end if;

  -- Already in the company (for example they were invited twice): keep the
  -- role they have, and just use the invite up.
  if not exists (select 1 from public.company_members m where m.company_id = inv.company_id and m.user_id = me) then
    insert into public.company_members (company_id, user_id, role) values (inv.company_id, me, inv.role);
  end if;
  update public.company_invites set accepted_by = me, accepted_at = now() where id = inv.id;
  return inv.company_id;
end;
$$;
comment on function public.accept_company_invite(text) is
  'Uses a one-time team invite code: adds the signed-in login to the company as admin or viewer, but only if the login''s confirmed email is the invited address. The only way to join a company someone else made.';
revoke all on function public.accept_company_invite(text) from public, anon;
grant execute on function public.accept_company_invite(text) to authenticated;

-- -----------------------------------------------------------------------------
-- list_company_members: who is in my company (owners only)
-- -----------------------------------------------------------------------------

-- Takes a company id. Returns one row per member: their login id, email,
-- role, when they joined, and whether the row is the caller. Refuses
-- anyone who is not an owner of that company. Why a function: emails are
-- kept in Supabase Auth (auth.users), which the API never exposes; this
-- shows an owner exactly the emails of their own company's members and
-- nothing else.
create function public.list_company_members(p_company uuid) returns table (
  user_id    uuid,
  email      text,
  role       text,
  joined_at  timestamptz,
  is_me      boolean
)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not app.is_owner(p_company) then
    raise exception 'only an owner can see the team list';
  end if;
  return query
    select m.user_id, u.email::text, m.role, m.created_at, m.user_id = (select auth.uid())
    from public.company_members m
    left join auth.users u on u.id = m.user_id
    where m.company_id = p_company
    order by m.created_at;
end;
$$;
comment on function public.list_company_members(uuid) is
  'Owners only: lists the members of their company with each person''s email and role, for the Team card in Settings.';
revoke all on function public.list_company_members(uuid) from public, anon;
grant execute on function public.list_company_members(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- Close the direct-insert gap on company_members
-- -----------------------------------------------------------------------------

-- No more "owner inserts any login": the policy and the right both go.
drop policy members_insert on public.company_members;
revoke insert, update on public.company_members from authenticated;
-- Owners may still change a member's role (admin <-> viewer); nothing else
-- in a row can be changed, so a row can never be pointed at another login
-- or moved to another company.
grant update (role) on public.company_members to authenticated;

-- app.guard_member_change — runs before a member row is changed or
-- removed. Takes the old and new rows; returns the row to keep, or refuses.
-- For a signed-in person (the server is not affected):
--   - an owner's row cannot be changed or removed (so a company can never
--     be left with no owner, and nobody can demote the owner);
--   - nobody can be made an owner by a role change.
-- Row-level security already limits all of this to the company's owners.
create function app.guard_member_change() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is null then
    return coalesce(new, old);
  end if;
  if old.role = 'owner' then
    raise exception 'an owner cannot be changed or removed here; please contact support';
  end if;
  if tg_op = 'UPDATE' and new.role = 'owner' then
    raise exception 'owners cannot be added by changing a role; please contact support';
  end if;
  return coalesce(new, old);
end;
$$;
comment on function app.guard_member_change() is
  'Trigger: signed-in owners may switch members between admin and viewer or remove them, but may not change or remove an owner, or promote anyone to owner. Server code is not affected.';

create trigger company_members_guard before update or delete on public.company_members
  for each row execute function app.guard_member_change();

-- -----------------------------------------------------------------------------
-- Staff invite caps: count from the audit log too (gap found while building
-- this; owner's standing rule of Dec 16, 2026 ET: fix gaps found along the way)
-- -----------------------------------------------------------------------------

-- Same limits as 20261222000000 (100 per company, 5 per record, 100 per
-- person, per 24 hours), but counted from audit_log, so making and
-- cancelling invites over and over no longer gets around them.
create or replace function app.limit_invites() returns trigger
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

  select count(*) into company_count from public.audit_log a
  where a.table_name = 'subject_invites' and a.action = 'insert'
    and a.company_id = new.company_id and a.changed_at > now() - interval '24 hours';
  if company_count >= 100 then
    raise exception 'invite_limit: your company has sent 100 invites in the last 24 hours; please try again tomorrow';
  end if;

  select count(*) into record_count from public.audit_log a
  where a.table_name = 'subject_invites' and a.action = 'insert'
    and a.company_id = new.company_id and a.new_values ->> 'subject_id' = new.subject_id::text
    and a.changed_at > now() - interval '24 hours';
  if record_count >= 5 then
    raise exception 'invite_limit: this person has had 5 invites in the last 24 hours; please try again tomorrow';
  end if;

  select count(*) into person_count from public.audit_log a
  where a.table_name = 'subject_invites' and a.action = 'insert'
    and a.actor_user_id = actor and a.changed_at > now() - interval '24 hours';
  if person_count >= 100 then
    raise exception 'invite_limit: you have sent 100 invites in the last 24 hours; please try again tomorrow';
  end if;

  return new;
end;
$$;
comment on function app.limit_invites() is
  'Trigger: refuses a new sign-in invite when the company already made 100, the record 5, or the signed-in person 100 (all companies), in the last 24 hours. Counts from the append-only audit log, so cancelling invites does not reset the count. Server code is not limited.';

-- The per-person counts above look up audit_log by who made the change;
-- this small index keeps that quick as the log grows. Only invite rows.
create index audit_log_invite_actor_idx on public.audit_log (actor_user_id, changed_at desc)
  where table_name in ('subject_invites', 'company_invites') and action = 'insert';

-- -----------------------------------------------------------------------------
-- create_company: now refuses a login that is already in a company
-- -----------------------------------------------------------------------------
create or replace function public.create_company(company_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  new_id uuid;
begin
  if (select auth.uid()) is null then
    raise exception 'sign in first';
  end if;
  -- One company per login for now: office staff are invited into the
  -- existing company instead (see the top of this file).
  if exists (select 1 from public.company_members m where m.user_id = (select auth.uid())) then
    raise exception 'already_member: you already belong to a company; ask its owner to invite others instead of making a second company';
  end if;
  insert into public.companies (name) values (company_name) returning id into new_id;
  insert into public.company_members (company_id, user_id, role) values (new_id, (select auth.uid()), 'owner');
  return new_id;
end;
$$;
comment on function public.create_company(text) is
  'Creates a company and makes the signed-in user its owner, in one step. Refuses a login that already belongs to a company (they should be invited instead).';

-- Trigger functions need no EXECUTE right to fire; keep the default off,
-- as 20261219000000 set up for the whole app schema.
revoke execute on function app.limit_company_invites(), app.guard_member_change(), app.limit_invites() from public, anon, authenticated;
