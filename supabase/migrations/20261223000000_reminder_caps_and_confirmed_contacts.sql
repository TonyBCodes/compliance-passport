-- 20261223000000_reminder_caps_and_confirmed_contacts.sql
--
-- WHAT THIS IS FOR
--   The safety rules the owner chose (Wed Dec 16, 2026, about 9:18 PM ET)
--   before daily reminder emails are switched on:
--
--   1. DAILY CAPS. Every email we send from docredi.com (reminders and
--      "please confirm" emails) is counted. When a company, or one email
--      address, has had its share in the last 24 hours, nothing more is
--      sent until the count drops. Why: anyone can sign up and type any
--      address as a reminder contact. Without a cap, someone could use us
--      to flood a stranger's inbox, and mail providers would start treating
--      every docredi.com email as spam, including real customers' reminders.
--
--   2. CONFIRM NEW ADDRESSES. An address that is neither the staff
--      member's own email (typed on their record) nor the email of one of
--      the company's own logins gets nothing until its owner clicks
--      "Yes, send me reminders" in a confirmation email. Why: it proves a
--      real person at that address wants the emails.
--
--   3. A "STOP" THAT STICKS. When someone clicks "stop" in a reminder (or
--      on the confirmation page), the address is remembered for that
--      company, so deleting the contact and adding it again cannot start
--      the emails again.
--
--   4. Reminders now follow the HOME's time zone (see
--      src/engine/subject-zone.ts), so the copy of the pack's default zone
--      the app used to save on each contact is cleared. A contact's own
--      time_zone stays available for a person who really is elsewhere.
--
-- WHO CAN DO WHAT
--   - Owners and admins still add and remove contacts as before, but the
--     database decides whether a new contact starts confirmed, and nobody
--     signed in can mark an address confirmed or undo someone's "stop".
--   - Only our server (no signed-in person) can confirm, record a stop,
--     or count sends. The counts and stop list hold no readable address,
--     only a fingerprint (house rule 5: hold less data).

-- ---------------------------------------------------------------------------
-- 1. Confirmation on each contact
-- ---------------------------------------------------------------------------

alter table public.notification_contacts
  add column confirmed_at timestamptz;

comment on column public.notification_contacts.confirmed_at is
  'When the address was confirmed for reminders. Set at once for a staff member''s own email and for the email of one of the company''s own logins; any other address is confirmed only when its owner clicks the link in our confirmation email. Email reminders go only to confirmed addresses. Only the server can set it.';

-- ---------------------------------------------------------------------------
-- 2. The address fingerprint used by the caps and the stop list
-- ---------------------------------------------------------------------------

-- app.email_fingerprint — takes an email address, returns a SHA-256
-- fingerprint of it (lower-cased, spaces trimmed) as 64 hex characters.
-- The same address always gives the same fingerprint, so we can count and
-- remember it without keeping the address itself. The app computes the
-- very same value in src/reminders/addresses.ts (a test checks they agree).
create function app.email_fingerprint(address text) returns text
language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(lower(trim(address)), 'UTF8')), 'hex')
$$;

comment on function app.email_fingerprint(text) is
  'SHA-256 of the lower-cased, trimmed email address, as hex. Lets the caps and the stop list work without storing the address.';

-- ---------------------------------------------------------------------------
-- 3. Every email we send, counted (for the daily caps)
-- ---------------------------------------------------------------------------

create table public.email_sends (
  id                bigint generated always as identity primary key,
  company_id        uuid not null references public.companies (id) on delete cascade,
  address_hash      text not null check (address_hash ~ '^[0-9a-f]{64}$'),
  kind              text not null check (kind in ('reminder', 'contact_confirm')),
  created_at        timestamptz not null default now()
);

comment on table public.email_sends is
  'One row per email we send from our domain (a daily reminder email or a "please confirm" email). Used only to enforce the daily caps. Holds no address, only its fingerprint. Rows older than 30 days are removed automatically.';
comment on column public.email_sends.id is 'Running number for the row.';
comment on column public.email_sends.company_id is 'The company the email was sent for.';
comment on column public.email_sends.address_hash is 'Fingerprint of the address it went to (app.email_fingerprint), never the address itself.';
comment on column public.email_sends.kind is 'reminder = a daily reminder email; contact_confirm = an email asking the owner of a new address to confirm.';
comment on column public.email_sends.created_at is 'When it was sent (UTC).';

create index email_sends_address_idx on public.email_sends (address_hash, created_at);
create index email_sends_company_idx on public.email_sends (company_id, created_at);
create index email_sends_created_idx on public.email_sends (created_at);

-- ---------------------------------------------------------------------------
-- 4. Addresses that said "stop", per company
-- ---------------------------------------------------------------------------

create table public.email_suppressions (
  company_id    uuid not null references public.companies (id) on delete cascade,
  address_hash  text not null check (address_hash ~ '^[0-9a-f]{64}$'),
  reason        text not null check (reason in ('stopped', 'declined')),
  created_at    timestamptz not null default now(),
  primary key (company_id, address_hash)
);

comment on table public.email_suppressions is
  'Addresses that asked a company''s reminders to stop. Checked before every send and whenever a contact is added, so removing and re-adding a contact cannot restart emails the person turned off. Holds only the address fingerprint.';
comment on column public.email_suppressions.company_id is 'The company whose reminders the person stopped.';
comment on column public.email_suppressions.address_hash is 'Fingerprint of the address (app.email_fingerprint).';
comment on column public.email_suppressions.reason is 'stopped = clicked "stop" in a reminder; declined = said "this is not me" on the confirmation page.';
comment on column public.email_suppressions.created_at is 'When the person asked to stop (UTC).';

-- Both tables are the server's alone: row-level security is on and there
-- are no policies, so signed-in people and visitors can read or change
-- nothing; the grants are removed as well (belt and braces).
alter table public.email_sends        enable row level security;
alter table public.email_suppressions enable row level security;
revoke all on public.email_sends, public.email_suppressions from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. The guard on notification_contacts
-- ---------------------------------------------------------------------------

-- app.guard_contact_confirmation — runs before every new or changed
-- contact. Takes the new row (and the old one on a change); returns it
-- with confirmed_at and opted_out_at set by the rules below. Server code
-- (no signed-in person) is left alone: it is what confirms addresses.
--
-- The rules, for a signed-in owner or admin:
--   - A contact starts confirmed only if it is the record's own email
--     (is_subject_self) or the email of a login that belongs to this
--     company. Anything else starts unconfirmed.
--   - Changing the address (or the "own email" flag) works the rule out
--     again. Any other change keeps confirmed_at as it was: it cannot be
--     set or cleared by hand.
--   - A "stop" (opted_out_at) can be set, but never cleared.
--   - An address on the company's stop list starts out stopped.
--
-- SECURITY DEFINER because it must read login emails (auth.users) and the
-- stop list, which signed-in people cannot see. It changes nothing else.
create function app.guard_contact_confirmation() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  address_changed boolean;
  is_login_email boolean;
begin
  if actor is null then
    return new;
  end if;

  address_changed := tg_op = 'INSERT'
    or new.address is distinct from old.address
    or new.channel is distinct from old.channel
    or new.is_subject_self is distinct from old.is_subject_self;

  if address_changed then
    select exists (
      select 1
      from public.company_members m
      join auth.users u on u.id = m.user_id
      where m.company_id = new.company_id
        and lower(trim(u.email)) = lower(trim(new.address))
    ) into is_login_email;

    new.confirmed_at := case
      when new.channel = 'email' and (new.is_subject_self or is_login_email) then now()
      else null
    end;
  else
    new.confirmed_at := old.confirmed_at;
  end if;

  -- A stop can never be undone by the company.
  if tg_op = 'UPDATE' and old.opted_out_at is not null then
    new.opted_out_at := old.opted_out_at;
  end if;

  -- An address that already asked this company to stop starts stopped.
  if new.opted_out_at is null and new.channel = 'email' and exists (
    select 1 from public.email_suppressions s
    where s.company_id = new.company_id and s.address_hash = app.email_fingerprint(new.address)
  ) then
    new.opted_out_at := now();
  end if;

  return new;
end;
$$;

comment on function app.guard_contact_confirmation() is
  'Trigger: decides whether a reminder contact starts confirmed (own email or a company login''s email) or must be confirmed by its owner; stops anyone signed in from marking an address confirmed or undoing a stop; starts addresses on the company''s stop list as stopped. Server code is not affected.';

create trigger notification_contacts_confirmation_guard
  before insert or update on public.notification_contacts
  for each row execute function app.guard_contact_confirmation();

-- ---------------------------------------------------------------------------
-- 6. Server-only functions: reserve a send, confirm, stop
-- ---------------------------------------------------------------------------

-- public.reserve_email_send — asks "may we send this email now?" and, if
-- yes, counts it straight away.
--
-- Takes: the company, the address, and the kind ('reminder' or
-- 'contact_confirm').
-- Returns one word:
--   ok                     counted; go ahead and send
--   stopped                the address asked this company to stop
--   address_limit          this address had 4 of our emails in 24 hours
--   company_limit          this company sent 300 emails in 24 hours
--   confirm_address_limit  this address had 2 "please confirm" emails in 24 hours
--   confirm_company_limit  this company sent 25 "please confirm" emails in 24 hours
--
-- WHY THESE NUMBERS
--   A person normally gets ONE reminder email a day from a company (all
--   their items are gathered into it), so 4 a day per address leaves room
--   for someone who works for two companies, or whose homes are in two
--   time zones, plus a confirmation. 300 a day covers a company with a few
--   hundred staff on its worst day. A real company rarely adds more than a
--   handful of new outside addresses a day, so 25 confirmations is plenty.
--   The address limit counts across ALL companies, so making extra
--   companies does not get around it. Held reminders are not lost: they
--   go out on a later run, once the count drops.
--
-- A lock on the address fingerprint makes two runs at the same moment
-- take turns, so they cannot both slip under a limit.
create function public.reserve_email_send(p_company_id uuid, p_address text, p_kind text) returns text
language plpgsql security definer set search_path = '' as $$
declare
  fp text := app.email_fingerprint(p_address);
  since timestamptz := now() - interval '24 hours';
begin
  if p_kind not in ('reminder', 'contact_confirm') then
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

  insert into public.email_sends (company_id, address_hash, kind) values (p_company_id, fp, p_kind);
  return 'ok';
end;
$$;

comment on function public.reserve_email_send(uuid, text, text) is
  'Server only. Checks the daily caps (4 per address across all companies, 300 per company, and for confirmation emails 2 per address and 25 per company) and the stop list; if the email may go, counts it and returns ok, otherwise returns the reason.';

-- public.confirm_contact — the owner of an address clicked "Yes, send me
-- reminders". Takes the contact's id; returns true if it is now confirmed,
-- false if the contact is gone or the address had asked to stop.
create function public.confirm_contact(p_contact_id uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  c public.notification_contacts;
begin
  select * into c from public.notification_contacts where id = p_contact_id;
  if not found or c.opted_out_at is not null then
    return false;
  end if;
  if exists (select 1 from public.email_suppressions where company_id = c.company_id and address_hash = app.email_fingerprint(c.address)) then
    return false;
  end if;
  update public.notification_contacts set confirmed_at = coalesce(confirmed_at, now()) where id = p_contact_id;
  return true;
end;
$$;

comment on function public.confirm_contact(uuid) is
  'Server only. Marks a reminder contact confirmed after its owner clicked the confirmation link. Refuses an address that asked to stop.';

-- public.stop_contact_emails — the owner of an address clicked "stop" (or
-- "this is not me"). Takes the contact's id and the reason ('stopped' or
-- 'declined'). Puts the address on the company's stop list and marks every
-- contact of that company with that address as stopped. Returns true if
-- the contact was found.
create function public.stop_contact_emails(p_contact_id uuid, p_reason text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  c public.notification_contacts;
  fp text;
begin
  if p_reason not in ('stopped', 'declined') then
    raise exception 'unknown reason';
  end if;
  select * into c from public.notification_contacts where id = p_contact_id;
  if not found then
    return false;
  end if;
  fp := app.email_fingerprint(c.address);
  insert into public.email_suppressions (company_id, address_hash, reason)
  values (c.company_id, fp, p_reason)
  on conflict (company_id, address_hash) do nothing;
  update public.notification_contacts
  set opted_out_at = coalesce(opted_out_at, now())
  where company_id = c.company_id and channel = 'email' and app.email_fingerprint(address) = fp;
  return true;
end;
$$;

comment on function public.stop_contact_emails(uuid, text) is
  'Server only. Records that an address asked a company''s reminder emails to stop, and marks all of that company''s contacts with that address as stopped.';

-- Only our server may call these three. Trigger and helper functions need
-- no EXECUTE right to work inside the database.
revoke execute on function public.reserve_email_send(uuid, text, text), public.confirm_contact(uuid), public.stop_contact_emails(uuid, text)
  from public, anon, authenticated;
grant execute on function public.reserve_email_send(uuid, text, text), public.confirm_contact(uuid), public.stop_contact_emails(uuid, text)
  to service_role;
revoke execute on function app.guard_contact_confirmation(), app.email_fingerprint(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7. Bring existing contacts in line
-- ---------------------------------------------------------------------------

-- Existing own emails and company-login emails count as confirmed, exactly
-- as they would if added today. Any other existing address must be
-- confirmed by its owner before it gets reminders (none have been sent yet).
update public.notification_contacts c
set confirmed_at = now()
where c.channel = 'email'
  and c.confirmed_at is null
  and (
    c.is_subject_self
    or exists (
      select 1 from public.company_members m join auth.users u on u.id = m.user_id
      where m.company_id = c.company_id and lower(trim(u.email)) = lower(trim(c.address))
    )
  );

-- The app used to copy the pack's default zone onto every contact, which
-- would override the home's zone. Nobody ever chose these, so clear them.
update public.notification_contacts set time_zone = null where time_zone is not null;
