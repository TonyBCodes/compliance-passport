-- =============================================================================
-- 20261215000000_engine_core.sql
-- The first database schema for Compliance Passport (phase 1, engine core).
--
-- WHAT THIS FILE DOES
--   Creates the tables that hold each customer's subjects (people, homes,
--   trucks...), the events that start their due dates, the credentials they
--   hold, and the statuses the engine works out. It also locks every table
--   down with row-level security (RLS), so one company can never read or
--   change another company's data, even if the app has a bug.
--
-- WHAT IS NOT IN THE DATABASE
--   The RULES. Rules live in YAML rule packs in Git, where every change is
--   reviewed (house rule 3, security baseline "Rule integrity"). The database
--   only records WHICH pack version (and its fingerprint) produced each
--   status, so any status can be traced back to the exact rules used.
--
-- HOW THIS MAPS TO MODEL v1 (Engine Stress Test), changes 1 to 4
--   1 Conditions        -> subjects.attributes and subject_links feed the
--                          "applies only if" tests
--   2 Links             -> credentials.credential_type (which credential
--                          satisfies which rule) and credentials.replaced_by
--   3 Event windows     -> subject_events
--   4 Evidence sources  -> credentials.source_id and verification_level
--
-- HOLD LESS DATA (house rule 5, security baseline)
--   There is deliberately no column for Social Security numbers, bank or
--   card numbers, license numbers, ID images, background-check reports, or
--   patient/client data. subjects.attributes also refuses the most obvious
--   of those keys (see the CHECK constraint on that column).
--
-- HOW ROW-LEVEL SECURITY WORKS HERE
--   Supabase signs each user in and tells Postgres who they are; auth.uid()
--   returns that user's id. Every customer table has a company_id. A policy
--   on each table says "you may see this row only if you are a member of
--   its company" (app.is_member) and "you may change it only if you are an
--   owner or admin there" (app.can_edit). tests/db/rls.test.ts proves it.
-- =============================================================================

-- A private schema for helper functions. Supabase's API only exposes the
-- "public" schema, so nothing in "app" can be called directly from a browser.
create schema if not exists app;
comment on schema app is 'Private helper functions for row-level security and auditing. Not exposed through the Supabase API.';

-- -----------------------------------------------------------------------------
-- companies: one row per customer business (the "tenant")
-- -----------------------------------------------------------------------------
create table public.companies (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(trim(name)) > 0),
  created_at timestamptz not null default now()
);
comment on table public.companies is 'One row per customer business. Every piece of customer data belongs to exactly one company, and row-level security keeps companies apart.';
comment on column public.companies.id is 'Unique id for the company, created automatically.';
comment on column public.companies.name is 'The company''s name as the customer typed it.';
comment on column public.companies.created_at is 'When the company was added (a moment in time, stored in UTC).';

-- -----------------------------------------------------------------------------
-- company_members: which signed-in users belong to which company, and their role
-- -----------------------------------------------------------------------------
create table public.company_members (
  company_id uuid not null references public.companies (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade,
  role       text not null check (role in ('owner', 'admin', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (company_id, user_id)
);
comment on table public.company_members is 'Links a signed-in user to a company they may see. A user can belong to several companies. This table is what row-level security checks.';
comment on column public.company_members.company_id is 'The company the user belongs to.';
comment on column public.company_members.user_id is 'The signed-in user (from Supabase Auth).';
comment on column public.company_members.role is 'owner = full control including members; admin = can add and change data; viewer = read only.';
comment on column public.company_members.created_at is 'When the user was added to the company.';

-- -----------------------------------------------------------------------------
-- Helper functions used by the policies below.
-- "security definer" lets them read company_members even though the caller's
-- own policies would hide other rows; "set search_path = ''" stops a known
-- trick where an attacker shadows a table name with their own.
-- -----------------------------------------------------------------------------
create function app.is_member(target_company uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.company_members m
    where m.company_id = target_company
      and m.user_id = (select auth.uid())
  );
$$;
comment on function app.is_member(uuid) is 'True when the signed-in user belongs to the given company in any role. Used by every "can read" policy.';

create function app.can_edit(target_company uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.company_members m
    where m.company_id = target_company
      and m.user_id = (select auth.uid())
      and m.role in ('owner', 'admin')
  );
$$;
comment on function app.can_edit(uuid) is 'True when the signed-in user is an owner or admin of the given company. Used by every "can change" policy.';

create function app.is_owner(target_company uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.company_members m
    where m.company_id = target_company
      and m.user_id = (select auth.uid())
      and m.role = 'owner'
  );
$$;
comment on function app.is_owner(uuid) is 'True when the signed-in user is an owner of the given company. Only owners manage members.';

-- -----------------------------------------------------------------------------
-- rule_pack_versions: a record of every rule pack version the engine has used
-- -----------------------------------------------------------------------------
create table public.rule_pack_versions (
  pack_id        text not null,
  version        text not null,
  content_hash   text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  status         text not null check (status in ('draft', 'reviewed', 'verified')),
  git_commit     text,
  registered_at  timestamptz not null default now(),
  primary key (pack_id, version)
);
comment on table public.rule_pack_versions is 'Every rule pack version the engine has loaded. The rules themselves live in Git; this table lets a status be traced to the exact pack text. Not customer data: every signed-in user may read it, and only the server (service role) may add to it.';
comment on column public.rule_pack_versions.pack_id is 'The pack''s id from its YAML file, e.g. us-mi-afc.';
comment on column public.rule_pack_versions.version is 'The pack''s version from its YAML file, e.g. 0.3.0-draft.';
comment on column public.rule_pack_versions.content_hash is 'SHA-256 fingerprint of the exact pack file text. If even one character changes, this changes.';
comment on column public.rule_pack_versions.status is 'draft, reviewed or verified, copied from the pack. Only verified packs should drive customer-facing "compliant" claims.';
comment on column public.rule_pack_versions.git_commit is 'The Git commit the pack file was read from, when known.';
comment on column public.rule_pack_versions.registered_at is 'When the server first loaded this version.';

-- -----------------------------------------------------------------------------
-- company_rule_packs: which rule packs a company has turned on
-- -----------------------------------------------------------------------------
create table public.company_rule_packs (
  company_id uuid not null references public.companies (id) on delete cascade,
  pack_id    text not null,
  policy     jsonb not null default '{}'::jsonb check (jsonb_typeof(policy) = 'object'),
  enabled_at timestamptz not null default now(),
  primary key (company_id, pack_id)
);
comment on table public.company_rule_packs is 'The rule packs a company uses, e.g. a Michigan AFC operator turns on us-mi-afc. The engine evaluates the company''s subjects against these packs.';
comment on column public.company_rule_packs.company_id is 'The company that turned the pack on.';
comment on column public.company_rule_packs.pack_id is 'The pack''s id, e.g. us-mi-afc. The newest loaded version is used unless pinned later.';
comment on column public.company_rule_packs.policy is 'The company''s own choices for this pack, such as fallback periods for cards with no end date. Not law: state and county rules live in the pack. Checked by the engine (loadCompanyPolicy) before use.';
comment on column public.company_rule_packs.enabled_at is 'When the company turned the pack on.';

-- -----------------------------------------------------------------------------
-- subjects: the things that must hold credentials (people, homes, trucks...)
-- -----------------------------------------------------------------------------
create table public.subjects (
  id           uuid primary key default gen_random_uuid(),
  company_id   uuid not null references public.companies (id) on delete cascade,
  kind         text not null check (kind ~ '^[a-z0-9][a-z0-9._-]*$'),
  display_name text not null check (length(trim(display_name)) > 0),
  attributes   jsonb not null default '{}'::jsonb
    check (jsonb_typeof(attributes) = 'object')
    -- Hold less data: refuse the most obvious sensitive keys outright.
    check (not (attributes ?| array[
      'ssn', 'social_security_number', 'bank_account', 'routing_number',
      'card_number', 'drivers_license_number', 'license_number',
      'date_of_birth', 'diagnosis', 'patient', 'client'
    ])),
  time_zone    text not null default 'America/New_York'
    check (time_zone ~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+)*$'),
  archived_at  timestamptz,
  created_at   timestamptz not null default now(),
  -- Lets other tables point at (company_id, id) together, so a row can
  -- never link to a subject in a different company.
  unique (company_id, id)
);
comment on table public.subjects is 'Anything that must hold credentials: a worker, a home, a business, a food truck. The kind must match a subject kind in the company''s rule pack.';
comment on column public.subjects.id is 'Unique id for the subject.';
comment on column public.subjects.company_id is 'The company this subject belongs to. Row-level security uses it.';
comment on column public.subjects.kind is 'The subject kind from the rule pack, e.g. person, home, business, vehicle.';
comment on column public.subjects.display_name is 'A name people recognize, e.g. "Jane D." or "Maple St. home". Keep it short; it is not a legal name field.';
comment on column public.subjects.attributes is 'Facts the rule pack''s conditions test, e.g. {"roles": ["direct_care_staff"]}. Only attributes the pack declares mean anything. Sensitive identifiers are refused.';
comment on column public.subjects.time_zone is 'The subject''s IANA time zone, e.g. America/Detroit. Used to work out "today" for this subject (house rule 8).';
comment on column public.subjects.archived_at is 'When the subject was archived (left, closed, sold). Archived subjects keep their history for audits.';
comment on column public.subjects.created_at is 'When the subject was added.';

-- -----------------------------------------------------------------------------
-- subject_links: named links between two subjects (a person works_at a home)
-- -----------------------------------------------------------------------------
create table public.subject_links (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references public.companies (id) on delete cascade,
  from_subject_id uuid not null,
  to_subject_id   uuid not null,
  link_type       text not null check (link_type ~ '^[a-z0-9][a-z0-9._-]*$'),
  starts_on       date,
  ends_on         date,
  created_at      timestamptz not null default now(),
  foreign key (company_id, from_subject_id) references public.subjects (company_id, id) on delete cascade,
  foreign key (company_id, to_subject_id)   references public.subjects (company_id, id) on delete cascade,
  check (from_subject_id <> to_subject_id),
  check (ends_on is null or starts_on is null or ends_on >= starts_on)
);
comment on table public.subject_links is 'A named link between two subjects of the same company, e.g. a person works_at a home, or a vehicle owned_by a business. Conditions in rule packs can look across these links.';
comment on column public.subject_links.id is 'Unique id for the link.';
comment on column public.subject_links.company_id is 'The company both subjects belong to. The foreign keys make a cross-company link impossible.';
comment on column public.subject_links.from_subject_id is 'The subject the link starts from (e.g. the person).';
comment on column public.subject_links.to_subject_id is 'The subject the link points to (e.g. the home).';
comment on column public.subject_links.link_type is 'The link type from the rule pack, e.g. works_at.';
comment on column public.subject_links.starts_on is 'First day the link applies, as a local calendar date. Empty = unknown or always.';
comment on column public.subject_links.ends_on is 'Last day the link applies. Empty = still current.';
comment on column public.subject_links.created_at is 'When the link was recorded.';

-- -----------------------------------------------------------------------------
-- subject_events: dated events that start due dates (model v1 change 3)
-- -----------------------------------------------------------------------------
create table public.subject_events (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references public.companies (id) on delete cascade,
  subject_id  uuid not null,
  event_type  text not null check (event_type ~ '^[a-z0-9][a-z0-9._-]*$'),
  occurred_on date not null,
  time_zone   text not null check (time_zone ~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+)*$'),
  created_at  timestamptz not null default now(),
  foreign key (company_id, subject_id) references public.subjects (company_id, id) on delete cascade
);
comment on table public.subject_events is 'Things that happened to a subject on a date, such as a hire or a license application. Rule packs measure due dates and freshness windows from these.';
comment on column public.subject_events.id is 'Unique id for the event.';
comment on column public.subject_events.company_id is 'The company the subject belongs to.';
comment on column public.subject_events.subject_id is 'The subject the event happened to.';
comment on column public.subject_events.event_type is 'The event type from the rule pack, e.g. hire or license_application.';
comment on column public.subject_events.occurred_on is 'The local calendar date it happened (no time of day).';
comment on column public.subject_events.time_zone is 'The time zone that occurred_on is in, e.g. America/Detroit (house rule 8).';
comment on column public.subject_events.created_at is 'When the event was recorded.';

-- -----------------------------------------------------------------------------
-- credentials: what each subject holds (cards, certificates, licenses)
-- -----------------------------------------------------------------------------
create table public.credentials (
  id                 uuid primary key default gen_random_uuid(),
  company_id         uuid not null references public.companies (id) on delete cascade,
  subject_id         uuid not null,
  credential_type    text not null check (credential_type ~ '^[a-z0-9][a-z0-9._-]*$'),
  issuer_name        text,
  issued_on          date,
  expires_on         date,
  issuer_time_zone   text not null check (issuer_time_zone ~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+)*$'),
  source_id          text,
  verification_level smallint not null default 1 check (verification_level between 1 and 4),
  review_status      text not null default 'pending' check (review_status in ('pending', 'verified', 'rejected')),
  replaced_by        uuid,
  created_by         uuid references auth.users (id),
  created_at         timestamptz not null default now(),
  foreign key (company_id, subject_id) references public.subjects (company_id, id) on delete cascade,
  check (expires_on is null or issued_on is null or expires_on >= issued_on),
  check (replaced_by is null or replaced_by <> id),
  -- Lets replaced_by and evaluation_results point at (company_id, id), so a
  -- link to another company's credential is impossible.
  unique (company_id, id)
);
alter table public.credentials
  add foreign key (company_id, replaced_by) references public.credentials (company_id, id);
comment on table public.credentials is 'One credential a subject holds: a card, certificate, license or record. A renewal adds a new row and points the old one at it (replaced_by), so history is never overwritten. No document numbers or images are stored here.';
comment on column public.credentials.id is 'Unique id for the credential record.';
comment on column public.credentials.company_id is 'The company the subject belongs to.';
comment on column public.credentials.subject_id is 'The subject who holds the credential.';
comment on column public.credentials.credential_type is 'What kind of credential this is, matching a rule pack requirement''s credential type (e.g. mi-afc.dcs.cpr). This is how a credential is matched to the rules it satisfies.';
comment on column public.credentials.issuer_name is 'Who issued it, as printed (e.g. a training company). Used to check against accepted-provider lists.';
comment on column public.credentials.issued_on is 'The issue or completion date printed on the document, as the issuer''s local calendar date.';
comment on column public.credentials.expires_on is 'The end date printed on the document, if any, as the issuer''s local calendar date. Never calculated and stored here; the engine works out fallbacks.';
comment on column public.credentials.issuer_time_zone is 'The issuer''s time zone, so the dates above keep their meaning (house rule 8).';
comment on column public.credentials.source_id is 'Which rule pack evidence source this proof came from (e.g. uploaded_certificate). The engine only accepts sources a rule allows.';
comment on column public.credentials.verification_level is '1 Self-reported, 2 Document on file, 3 Reviewed by a person, 4 Confirmed with the source. The engine caps it at the source''s maximum.';
comment on column public.credentials.review_status is 'pending = not checked yet (does not count as met); verified = checked and accepted; rejected = checked and refused (ignored).';
comment on column public.credentials.replaced_by is 'The newer record that replaced this one, e.g. after a renewal. Replaced records are kept for audits but no longer count.';
comment on column public.credentials.created_by is 'The signed-in user who added the record.';
comment on column public.credentials.created_at is 'When the record was added.';

-- -----------------------------------------------------------------------------
-- evaluation_results: the statuses the engine worked out, kept as history
-- -----------------------------------------------------------------------------
create table public.evaluation_results (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null references public.companies (id) on delete cascade,
  subject_id     uuid not null,
  requirement_id text not null,
  status         text not null check (status in (
    'not_applicable', 'met', 'upcoming', 'expiring_soon', 'not_evaluated',
    'needs_review', 'blocked', 'missing', 'expired')),
  due_on         date,
  valid_until    date,
  credential_id  uuid,
  pack_id        text not null,
  pack_version   text not null,
  pack_hash      text not null check (pack_hash ~ '^[0-9a-f]{64}$'),
  as_of          date not null,
  reasons        jsonb not null default '[]'::jsonb check (jsonb_typeof(reasons) = 'array'),
  warnings       jsonb not null default '[]'::jsonb check (jsonb_typeof(warnings) = 'array'),
  evaluated_at   timestamptz not null default now(),
  foreign key (company_id, subject_id) references public.subjects (company_id, id) on delete cascade,
  -- "set null (credential_id)" clears only that column, keeping company_id.
  foreign key (company_id, credential_id) references public.credentials (company_id, id) on delete set null (credential_id),
  foreign key (pack_id, pack_version) references public.rule_pack_versions (pack_id, version)
);
comment on table public.evaluation_results is 'History of every status the engine worked out. Each row records the exact rule pack version and fingerprint used, so a status can always be explained later. Rows are added, never changed.';
comment on column public.evaluation_results.id is 'Unique id for the result.';
comment on column public.evaluation_results.company_id is 'The company the subject belongs to.';
comment on column public.evaluation_results.subject_id is 'The subject that was evaluated.';
comment on column public.evaluation_results.requirement_id is 'The rule pack requirement id, e.g. mi-afc.dcs.cpr.';
comment on column public.evaluation_results.status is 'The engine''s answer: not_applicable, met, upcoming, expiring_soon, not_evaluated, needs_review, blocked, missing or expired.';
comment on column public.evaluation_results.due_on is 'When the requirement is or was due, if known.';
comment on column public.evaluation_results.valid_until is 'The last day the proof is good for, if it has an end.';
comment on column public.evaluation_results.credential_id is 'The credential the engine used as proof, if any.';
comment on column public.evaluation_results.pack_id is 'The rule pack used.';
comment on column public.evaluation_results.pack_version is 'The rule pack version used.';
comment on column public.evaluation_results.pack_hash is 'The SHA-256 fingerprint of the pack text used. Proves which rules produced this status.';
comment on column public.evaluation_results.as_of is 'The local date the engine treated as "today".';
comment on column public.evaluation_results.reasons is 'The engine''s plain-English reasons for the status, as a list.';
comment on column public.evaluation_results.warnings is 'Things a person should look at, as a list (open rule questions, proof that did not count).';
comment on column public.evaluation_results.evaluated_at is 'When the engine ran.';

-- -----------------------------------------------------------------------------
-- audit_log: an append-only record of who changed what, and when
-- -----------------------------------------------------------------------------
create table public.audit_log (
  id            bigint generated always as identity primary key,
  -- Deliberately not a foreign key: the log must outlive the rows (and
  -- even the company) it describes.
  company_id    uuid not null,
  actor_user_id uuid,
  action        text not null check (action in ('insert', 'update', 'delete')),
  table_name    text not null,
  row_id        text not null,
  changed_at    timestamptz not null default now(),
  old_values    jsonb,
  new_values    jsonb
);
comment on table public.audit_log is 'Append-only record of every change to customer data, written automatically by triggers. Nobody can edit or delete a row, not even the server.';
comment on column public.audit_log.id is 'Running number for the log entry.';
comment on column public.audit_log.company_id is 'The company whose data changed. Not a foreign key, so the log survives deletions.';
comment on column public.audit_log.actor_user_id is 'The signed-in user who made the change. Empty when the server made it.';
comment on column public.audit_log.action is 'insert, update or delete.';
comment on column public.audit_log.table_name is 'The table that changed.';
comment on column public.audit_log.row_id is 'The id of the row that changed.';
comment on column public.audit_log.changed_at is 'When the change happened.';
comment on column public.audit_log.old_values is 'The row before the change (empty for an insert).';
comment on column public.audit_log.new_values is 'The row after the change (empty for a delete).';

-- Indexes for the lookups the app and policies make most often.
create index subjects_company_idx           on public.subjects (company_id, kind);
create index subject_links_from_idx         on public.subject_links (company_id, from_subject_id);
create index subject_events_subject_idx     on public.subject_events (company_id, subject_id, event_type);
create index credentials_subject_idx        on public.credentials (company_id, subject_id, credential_type);
create index evaluation_results_subject_idx on public.evaluation_results (company_id, subject_id, evaluated_at desc);
create index audit_log_company_idx          on public.audit_log (company_id, changed_at desc);
create index company_members_user_idx       on public.company_members (user_id);

-- -----------------------------------------------------------------------------
-- Audit triggers
-- -----------------------------------------------------------------------------
create function app.write_audit() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  rec jsonb := to_jsonb(coalesce(new, old));
begin
  insert into public.audit_log (company_id, actor_user_id, action, table_name, row_id, old_values, new_values)
  values (
    (rec ->> 'company_id')::uuid,
    (select auth.uid()),
    lower(tg_op),
    tg_table_name,
    coalesce(rec ->> 'id', rec ->> 'user_id', ''),
    case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end,
    case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end
  );
  return coalesce(new, old);
end;
$$;
comment on function app.write_audit() is 'Trigger function: copies every insert, update and delete on customer tables into audit_log, with the signed-in user.';

create function app.refuse_change() returns trigger
language plpgsql as $$
begin
  raise exception 'audit_log and evaluation_results are append-only: rows cannot be changed or deleted';
end;
$$;
comment on function app.refuse_change() is 'Trigger function: stops any update or delete on append-only tables.';

create trigger audit_company_members after insert or update or delete on public.company_members for each row execute function app.write_audit();
create trigger audit_subjects        after insert or update or delete on public.subjects        for each row execute function app.write_audit();
create trigger audit_subject_links   after insert or update or delete on public.subject_links   for each row execute function app.write_audit();
create trigger audit_subject_events  after insert or update or delete on public.subject_events  for each row execute function app.write_audit();
create trigger audit_credentials     after insert or update or delete on public.credentials     for each row execute function app.write_audit();
create trigger audit_company_packs   after insert or update or delete on public.company_rule_packs for each row execute function app.write_audit();

create trigger audit_log_append_only          before update or delete on public.audit_log          for each row execute function app.refuse_change();
create trigger evaluation_results_append_only before update or delete on public.evaluation_results for each row execute function app.refuse_change();

-- -----------------------------------------------------------------------------
-- create_company: the only way to make a company, so its first owner is
-- always set at the same moment.
-- -----------------------------------------------------------------------------
create function public.create_company(company_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  new_id uuid;
begin
  if (select auth.uid()) is null then
    raise exception 'sign in first';
  end if;
  insert into public.companies (name) values (company_name) returning id into new_id;
  insert into public.company_members (company_id, user_id, role) values (new_id, (select auth.uid()), 'owner');
  return new_id;
end;
$$;
comment on function public.create_company(text) is 'Creates a company and makes the signed-in user its owner, in one step.';

-- -----------------------------------------------------------------------------
-- Row-level security: turn it on everywhere, then say exactly who may do what.
-- With RLS on and no matching policy, the answer is always "no".
-- -----------------------------------------------------------------------------
alter table public.companies          enable row level security;
alter table public.company_members    enable row level security;
alter table public.rule_pack_versions enable row level security;
alter table public.company_rule_packs enable row level security;
alter table public.subjects           enable row level security;
alter table public.subject_links      enable row level security;
alter table public.subject_events     enable row level security;
alter table public.credentials        enable row level security;
alter table public.evaluation_results enable row level security;
alter table public.audit_log          enable row level security;

-- companies: members read; owners rename. Creation goes through create_company.
create policy companies_read   on public.companies for select to authenticated using (app.is_member(id));
create policy companies_update on public.companies for update to authenticated using (app.is_owner(id)) with check (app.is_owner(id));

-- company_members: members see who else is in the company; owners manage it.
create policy members_read   on public.company_members for select to authenticated using (app.is_member(company_id));
create policy members_insert on public.company_members for insert to authenticated with check (app.is_owner(company_id));
create policy members_update on public.company_members for update to authenticated using (app.is_owner(company_id)) with check (app.is_owner(company_id));
create policy members_delete on public.company_members for delete to authenticated using (app.is_owner(company_id));

-- rule_pack_versions: shared reference data; anyone signed in may read.
create policy pack_versions_read on public.rule_pack_versions for select to authenticated using (true);

-- The same pattern for every customer data table: members read, editors change.
create policy company_packs_read  on public.company_rule_packs for select to authenticated using (app.is_member(company_id));
create policy company_packs_write on public.company_rule_packs for all    to authenticated using (app.can_edit(company_id)) with check (app.can_edit(company_id));

create policy subjects_read  on public.subjects for select to authenticated using (app.is_member(company_id));
create policy subjects_write on public.subjects for all    to authenticated using (app.can_edit(company_id)) with check (app.can_edit(company_id));

create policy links_read  on public.subject_links for select to authenticated using (app.is_member(company_id));
create policy links_write on public.subject_links for all    to authenticated using (app.can_edit(company_id)) with check (app.can_edit(company_id));

create policy events_read  on public.subject_events for select to authenticated using (app.is_member(company_id));
create policy events_write on public.subject_events for all    to authenticated using (app.can_edit(company_id)) with check (app.can_edit(company_id));

create policy credentials_read  on public.credentials for select to authenticated using (app.is_member(company_id));
create policy credentials_write on public.credentials for all    to authenticated using (app.can_edit(company_id)) with check (app.can_edit(company_id));

-- evaluation_results: members read; editors (or the server) add. No update/delete.
create policy results_read   on public.evaluation_results for select to authenticated using (app.is_member(company_id));
create policy results_insert on public.evaluation_results for insert to authenticated with check (app.can_edit(company_id));

-- audit_log: owners and admins read their own company's log. Only the
-- trigger writes to it, so there is no insert policy for users.
create policy audit_read on public.audit_log for select to authenticated using (app.can_edit(company_id));

-- -----------------------------------------------------------------------------
-- Privileges. RLS decides WHICH rows; these grants decide which actions are
-- possible at all. Signed-out visitors (anon) get nothing.
-- -----------------------------------------------------------------------------
revoke all on all tables in schema public from anon;
revoke all on function public.create_company(text) from public, anon;
grant usage on schema app to authenticated;
grant execute on function app.is_member(uuid), app.can_edit(uuid), app.is_owner(uuid) to authenticated;
grant execute on function public.create_company(text) to authenticated;

grant select, update                 on public.companies          to authenticated;
grant select, insert, update, delete on public.company_members    to authenticated;
grant select                         on public.rule_pack_versions to authenticated;
grant select, insert, update, delete on public.company_rule_packs to authenticated;
grant select, insert, update, delete on public.subjects           to authenticated;
grant select, insert, update, delete on public.subject_links      to authenticated;
grant select, insert, update, delete on public.subject_events     to authenticated;
grant select, insert, update, delete on public.credentials        to authenticated;
grant select, insert                 on public.evaluation_results to authenticated;
grant select                         on public.audit_log          to authenticated;
