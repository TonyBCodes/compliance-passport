-- 20261221000000_company_details_and_duplicate_keys.sql
--
-- WHAT THIS IS FOR (owner's ask, Dec 16, 2026 ET)
--   1. A few more details about each company, asked at sign-up: its legal
--      name, phone, mailing address and roughly how many homes (or other
--      locations) it runs. All optional, so sign-up stays quick.
--   2. Duplicate checks for records such as homes:
--        - the same home twice in one company (same street address + ZIP);
--        - the same licensed home in two companies (same state license
--          number), which usually means a mistake or a sold home that the
--          old owner has not archived yet.
--
-- HOW THE DUPLICATE CHECK WORKS
--   Which answers make a record "the same" is decided by the rule pack
--   ("unique_by" on a subject kind; house rule 3). When a record is saved,
--   the app tidies those answers (e.g. "123 Main Street" and "123 MAIN ST."
--   become the same text), turns them into a fingerprint (a SHA-256 hash)
--   and saves the fingerprint in subject_unique_keys. Unique indexes on
--   that table then refuse a second record with the same fingerprint.
--
--   Why a fingerprint and not the address itself: this table only needs to
--   tell "same or different". Keeping a hash, not a second copy of every
--   address, follows house rule 5 (hold less data).
--
--   Why the database, not just the app: two people saving at the same
--   moment could both pass an app-side check. A unique index cannot be
--   raced.
--
--   Archived records give up their fingerprints, so a closed or sold home
--   does not block the new owner from adding it.
--
-- WHO CAN SEE AND CHANGE IT
--   Company members can read their own company's fingerprints; owners and
--   admins add and remove them. Another company can see nothing (tested in
--   tests/db/duplicate-keys.test.ts), but the "all companies" index still
--   refuses a second company's copy: that is the point of it. The refusal
--   only says "already registered", never which company has it.

-- -----------------------------------------------------------------------------
-- 1. Company details
-- -----------------------------------------------------------------------------
alter table public.companies
  add column legal_name            text check (legal_name is null or length(legal_name) between 1 and 160),
  add column phone                 text check (phone is null or length(phone) between 1 and 40),
  add column mailing_street        text check (mailing_street is null or length(mailing_street) between 1 and 200),
  add column mailing_city          text check (mailing_city is null or length(mailing_city) between 1 and 100),
  add column mailing_region        text check (mailing_region is null or length(mailing_region) between 1 and 50),
  add column mailing_postal_code   text check (mailing_postal_code is null or length(mailing_postal_code) between 1 and 20),
  add column approx_location_count integer check (approx_location_count is null or approx_location_count between 1 and 10000);

comment on column public.companies.legal_name is 'The company''s legal (registered) name, when it differs from the everyday name in "name". Optional.';
comment on column public.companies.phone is 'The company''s main business phone number. Optional. A business number, never a person''s private one.';
comment on column public.companies.mailing_street is 'Street line of the company''s mailing address (its office, not a home it runs). Optional.';
comment on column public.companies.mailing_city is 'City of the company''s mailing address. Optional.';
comment on column public.companies.mailing_region is 'State (or province) of the company''s mailing address, e.g. MI. Optional.';
comment on column public.companies.mailing_postal_code is 'ZIP (postal) code of the company''s mailing address. Optional.';
comment on column public.companies.approx_location_count is 'Roughly how many homes (or trucks, or other locations) the company runs, as typed at sign-up. Helps with setup and pricing; not checked against the records.';

-- -----------------------------------------------------------------------------
-- 2. subject_unique_keys: fingerprints that must not repeat
-- -----------------------------------------------------------------------------
create table public.subject_unique_keys (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies (id) on delete cascade,
  subject_id  uuid not null,
  key_name    text not null check (key_name ~ '^[a-z0-9][a-z0-9._:-]*$' and length(key_name) <= 200),
  scope       text not null check (scope in ('company', 'all_companies')),
  value_hash  text not null check (value_hash ~ '^[0-9a-f]{64}$'),
  created_at  timestamptz not null default now(),
  -- The record must be in the same company (no cross-company pointers),
  -- and its fingerprints go when the record is deleted.
  foreign key (company_id, subject_id) references public.subjects (company_id, id) on delete cascade,
  -- One fingerprint per rule per record.
  unique (subject_id, key_name)
);

comment on table public.subject_unique_keys is 'Fingerprints (hashes) of the answers that make a record unique, e.g. a home''s street address + ZIP code, or its state license number. Unique indexes stop the same home being added twice. Which answers count is set by the rule pack (unique_by). Archived records have none.';
comment on column public.subject_unique_keys.id is 'Unique id for this fingerprint row.';
comment on column public.subject_unique_keys.company_id is 'The company the record belongs to. Row-level security uses it.';
comment on column public.subject_unique_keys.subject_id is 'The record (home, truck...) this fingerprint belongs to.';
comment on column public.subject_unique_keys.key_name is 'Which uniqueness rule this is: "<pack id>:<subject kind>:<rule id>", e.g. us-mi-afc:home:address.';
comment on column public.subject_unique_keys.scope is 'company = must be unique within one company (e.g. an address); all_companies = must be unique across every company (e.g. a state license number).';
comment on column public.subject_unique_keys.value_hash is 'SHA-256 (hex) of the tidied answers. Only used to compare; the answers themselves stay on the record.';
comment on column public.subject_unique_keys.created_at is 'When this fingerprint was saved.';

-- The two rules. "where" makes each index apply to its own scope only.
create unique index subject_unique_keys_company_idx
  on public.subject_unique_keys (company_id, key_name, value_hash)
  where scope = 'company';
create unique index subject_unique_keys_all_companies_idx
  on public.subject_unique_keys (key_name, value_hash)
  where scope = 'all_companies';

alter table public.subject_unique_keys enable row level security;

create policy subject_unique_keys_read on public.subject_unique_keys
  for select to authenticated using (app.is_member(company_id));
create policy subject_unique_keys_insert on public.subject_unique_keys
  for insert to authenticated with check (app.can_edit(company_id));
create policy subject_unique_keys_delete on public.subject_unique_keys
  for delete to authenticated using (app.can_edit(company_id));

-- No update: a changed answer means delete the old fingerprint, add a new one.
grant select, insert, delete on public.subject_unique_keys to authenticated;

-- -----------------------------------------------------------------------------
-- 3. set_subject_keys: replace a record's fingerprints in one step
-- -----------------------------------------------------------------------------
-- Takes the record's id and a JSON list like
--   [{"key_name": "us-mi-afc:home:address", "scope": "company", "value_hash": "ab12..."}]
-- Removes the record's old fingerprints and saves the new ones, all or
-- nothing: if any new one is already taken, nothing changes and the error
-- message is "duplicate_key:<key_name>", so the app can say which rule.
-- An empty list removes them all (used when a record is archived).
--
-- SECURITY INVOKER (the default): it runs as the signed-in person, so
-- row-level security still decides what they may touch.
create function public.set_subject_keys(p_subject_id uuid, p_keys jsonb) returns void
language plpgsql set search_path = '' as $$
declare
  v_company uuid;
  k jsonb;
begin
  if jsonb_typeof(p_keys) <> 'array' then
    raise exception 'keys must be a list';
  end if;
  -- Row-level security hides records of other companies, so this also
  -- refuses a record the person cannot see.
  select company_id into v_company from public.subjects where id = p_subject_id;
  if v_company is null then
    raise exception 'record not found';
  end if;

  delete from public.subject_unique_keys where subject_id = p_subject_id;

  for k in select * from jsonb_array_elements(p_keys) loop
    begin
      insert into public.subject_unique_keys (company_id, subject_id, key_name, scope, value_hash)
      values (v_company, p_subject_id, k ->> 'key_name', k ->> 'scope', k ->> 'value_hash');
    exception when unique_violation then
      -- Say which rule failed, and nothing about the other record.
      raise exception using errcode = '23505', message = 'duplicate_key:' || (k ->> 'key_name');
    end;
  end loop;
end;
$$;
comment on function public.set_subject_keys(uuid, jsonb) is 'Replaces a record''s duplicate-check fingerprints in one all-or-nothing step. Fails with "duplicate_key:<key_name>" when another record already has one. Runs as the signed-in user, so row-level security applies.';

revoke execute on function public.set_subject_keys(uuid, jsonb) from public, anon;
grant execute on function public.set_subject_keys(uuid, jsonb) to authenticated;
