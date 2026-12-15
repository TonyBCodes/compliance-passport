-- =============================================================================
-- 20261216000000_documents_and_reminders.sql
-- Phase 2: document uploads, dates read by the AI worker, and reminders.
--
-- WHAT THIS FILE ADDS
--   documents              one row per uploaded file (the file itself lives
--                          in private storage, never in the database)
--   document_extractions   what the AI worker read from a file. A suggestion
--                          only: it never counts until a person approves it
--   notification_contacts  who gets reminders, by email or text message
--   reminder_deliveries    every reminder we sent (or failed to send), so
--                          nobody gets the same reminder twice
--   document_access_log    every view, print and download of a kept original
--   subjects.account_user_id  lets a person (an employee, a truck operator)
--                          sign in and see their OWN documents and statuses
--
-- KEPT ORIGINALS (owner decision, Dec 14, 2026 ET)
--   Approved originals are kept, encrypted with the company's own key
--   (src/documents/encryption.ts), for the rule pack's record-keeping
--   period, so they can be shown or printed for inspections; then deleted.
--   Every view and print is logged. ID images and background-check reports
--   are never kept (house rule 5).
--
-- THE KEY SAFETY RULE: UPLOADS STAY PENDING UNTIL A PERSON VERIFIES THEM
--   The server (and the AI worker behind it) can create documents and
--   extractions, but a trigger (app.guard_document_review) refuses to mark
--   a document verified or rejected unless a signed-in person does it, and
--   records who. So no bug in the pipeline, and no trick hidden in an
--   uploaded document, can ever turn an upload into a "met" requirement on
--   its own (house rule 7, security baseline "Document pipeline and AI").
--
-- WHO WRITES WHAT
--   Server (Supabase service role, which skips row-level security):
--     creates documents after the malware scan, saves extractions, records
--     reminder deliveries, deletes originals.
--   Signed-in owners/admins (through row-level security):
--     approve or reject a pending document, manage notification contacts.
--   Everyone in the company: can read their company's rows. Nobody can read
--   another company's rows (tests/db/rls.test.ts proves it).
--
-- HOLD LESS DATA (house rule 5)
--   No file names, no file contents, no document numbers. The AI worker is
--   told not to read out ID numbers, and the code strips long digit runs
--   from anything it returns (src/extraction/output-schema.ts).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- documents: one uploaded file and where it is in the pipeline
-- -----------------------------------------------------------------------------
create table public.documents (
  id                  uuid primary key default gen_random_uuid(),
  company_id          uuid not null references public.companies (id) on delete cascade,
  subject_id          uuid not null,
  uploaded_by         uuid references auth.users (id),
  status              text not null check (status in (
    'rejected_file',        -- wrong type, too big, or risky content; nothing stored
    'rejected_malware',     -- the malware scan found something; nothing stored
    'scan_failed',          -- the scanner could not answer; nothing stored (fail closed)
    'awaiting_extraction',  -- clean and stored; waiting for the AI worker
    'awaiting_review',      -- the worker is done (or gave up); a person must check it
    'verified',             -- a person approved it and a credential was created
    'rejected',             -- a person refused it
    'expired_unreviewed'    -- nobody reviewed it in time; the original was deleted
  )),
  rejection_reason    text check (rejection_reason is null or length(rejection_reason) <= 300),
  media_type          text check (media_type is null or media_type in ('application/pdf', 'image/jpeg', 'image/png')),
  size_bytes          integer not null check (size_bytes >= 0),
  sha256              text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  storage_path        text,
  scanned_at          timestamptz,
  scan_engine         text,
  reviewed_by         uuid references auth.users (id),
  reviewed_at         timestamptz,
  review_note         text check (review_note is null or length(review_note) <= 500),
  credential_id       uuid,
  original_deleted_at timestamptz,
  encryption_key_version smallint check (encryption_key_version is null or encryption_key_version > 0),
  retention_rule      jsonb check (retention_rule is null or jsonb_typeof(retention_rule) = 'object'),
  retain_until        date,
  created_at          timestamptz not null default now(),
  foreign key (company_id, subject_id) references public.subjects (company_id, id) on delete cascade,
  -- A stored file is always encrypted: no path without a key version.
  check (storage_path is null or encryption_key_version is not null),
  foreign key (company_id, credential_id) references public.credentials (company_id, id) on delete set null (credential_id),
  -- A verified document must point at the credential it created.
  check (status <> 'verified' or credential_id is not null),
  -- Lets document_extractions point at (company_id, id).
  unique (company_id, id)
);
comment on table public.documents is 'One uploaded file (a card, certificate or license) and where it is in the pipeline. The file itself is kept encrypted in private storage for the rule pack''s record-keeping period (for inspections), then deleted. Uploads never count toward compliance until a person verifies them.';
comment on column public.documents.id is 'Unique id for the upload.';
comment on column public.documents.company_id is 'The company the upload belongs to. Row-level security uses it.';
comment on column public.documents.subject_id is 'The subject (person, home, truck...) the document is about.';
comment on column public.documents.uploaded_by is 'The signed-in user who uploaded it, if known.';
comment on column public.documents.status is 'Where the upload is: rejected_file, rejected_malware, scan_failed, awaiting_extraction, awaiting_review, verified, rejected or expired_unreviewed. Only a signed-in person can set verified or rejected.';
comment on column public.documents.rejection_reason is 'A short plain-English reason when the file was refused (by the checks or by a person). Never contains document text.';
comment on column public.documents.media_type is 'The file type, worked out from the file''s first bytes (not from its name): PDF, JPEG or PNG. Empty when the file was refused because it is none of those.';
comment on column public.documents.size_bytes is 'The file size in bytes (after metadata was removed, for accepted files).';
comment on column public.documents.sha256 is 'SHA-256 fingerprint of the stored file, to spot duplicates and prove what was reviewed.';
comment on column public.documents.storage_path is 'Where the encrypted file sits in the private storage bucket. Empty once the original is deleted.';
comment on column public.documents.scanned_at is 'When the malware scan finished.';
comment on column public.documents.scan_engine is 'Which scanner checked the file, e.g. clamav.';
comment on column public.documents.reviewed_by is 'The person who approved or rejected the upload. Required for those two statuses.';
comment on column public.documents.reviewed_at is 'When the person approved or rejected it.';
comment on column public.documents.review_note is 'An optional note from the reviewer, e.g. why it was rejected.';
comment on column public.documents.credential_id is 'The credential created when a person approved the upload.';
comment on column public.documents.original_deleted_at is 'When the original file was deleted from storage (security baseline: keep documents only as long as needed).';
comment on column public.documents.encryption_key_version is 'Which master key version encrypted the stored file (each company gets its own key derived from it). Needed to decrypt, and to find files to re-encrypt when a key is replaced.';
comment on column public.documents.retention_rule is 'The rule pack''s record-keeping rule for this document, copied when it was approved (keep or not, how long, counted from what, and the citation).';
comment on column public.documents.retain_until is 'The last day the original is kept for inspections; it is deleted after this. Empty while waiting for the event it counts from (e.g. the employee''s last day).';
comment on column public.documents.created_at is 'When the upload arrived.';

-- -----------------------------------------------------------------------------
-- document_extractions: what the AI worker read from a file (a suggestion)
-- -----------------------------------------------------------------------------
create table public.document_extractions (
  id                    uuid primary key default gen_random_uuid(),
  company_id            uuid not null references public.companies (id) on delete cascade,
  document_id           uuid not null,
  outcome               text not null check (outcome in ('read', 'unreadable', 'refused', 'failed')),
  model                 text not null,
  credential_type       text check (credential_type is null or credential_type ~ '^[a-z0-9][a-z0-9._-]*$'),
  issuer_name           text check (issuer_name is null or length(issuer_name) <= 120),
  issued_on             date,
  expires_on            date,
  confidence            text check (confidence is null or confidence in ('high', 'medium', 'low')),
  instructions_detected boolean not null default false,
  sensitive_numbers_visible boolean not null default false,
  notes                 text check (notes is null or length(notes) <= 300),
  created_at            timestamptz not null default now(),
  foreign key (company_id, document_id) references public.documents (company_id, id) on delete cascade
);
comment on table public.document_extractions is 'What the AI worker read from an uploaded file: the credential type it thinks it is, the issuer and the dates. A suggestion for the reviewer only; it never counts as proof. Rows are added, never changed.';
comment on column public.document_extractions.id is 'Unique id for the extraction.';
comment on column public.document_extractions.company_id is 'The company the document belongs to.';
comment on column public.document_extractions.document_id is 'The upload this was read from.';
comment on column public.document_extractions.outcome is 'read = the worker returned valid fields; unreadable = it could not find them; refused = the model declined; failed = an error. A person reviews every outcome.';
comment on column public.document_extractions.model is 'The AI model that read the document, for audits.';
comment on column public.document_extractions.credential_type is 'The rule pack credential type the worker thinks this is, chosen only from the list the pack allows.';
comment on column public.document_extractions.issuer_name is 'The issuer''s name as printed, e.g. a training company.';
comment on column public.document_extractions.issued_on is 'The issue or completion date the worker read, as printed (issuer''s local date).';
comment on column public.document_extractions.expires_on is 'The end date the worker read, as printed (issuer''s local date). Empty when the document shows none.';
comment on column public.document_extractions.confidence is 'How sure the worker says it is: high, medium or low.';
comment on column public.document_extractions.instructions_detected is 'True when the document contained text that tried to give instructions (a prompt-injection attempt). The reviewer is warned.';
comment on column public.document_extractions.sensitive_numbers_visible is 'True when the worker saw an ID, license, bank, card or Social Security number on the document (it never copies it). The reviewer confirms; if true, the original is not kept.';
comment on column public.document_extractions.notes is 'A short note from the worker for the reviewer, with long numbers removed.';
comment on column public.document_extractions.created_at is 'When the worker finished.';

-- -----------------------------------------------------------------------------
-- notification_contacts: who receives reminders, and how
-- -----------------------------------------------------------------------------
create table public.notification_contacts (
  id             uuid primary key default gen_random_uuid(),
  company_id     uuid not null references public.companies (id) on delete cascade,
  subject_id     uuid,
  channel        text not null check (channel in ('email', 'sms')),
  address        text not null,
  time_zone      text check (time_zone is null or time_zone ~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+)*$'),
  sms_consent_at timestamptz,
  opted_out_at   timestamptz,
  created_at     timestamptz not null default now(),
  foreign key (company_id, subject_id) references public.subjects (company_id, id) on delete cascade,
  -- Basic shape checks. Phone numbers in E.164 form, e.g. +13135550100.
  check (channel <> 'email' or address ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  check (channel <> 'sms' or address ~ '^\+[1-9][0-9]{7,14}$'),
  -- US law (TCPA) and carrier rules: no texts without recorded consent.
  check (channel <> 'sms' or sms_consent_at is not null),
  unique (company_id, subject_id, channel, address)
);
comment on table public.notification_contacts is 'Who receives reminders. A contact tied to a subject (e.g. the worker themself) hears about that subject only; a contact with no subject (e.g. the home''s administrator) hears about every subject in the company.';
comment on column public.notification_contacts.id is 'Unique id for the contact.';
comment on column public.notification_contacts.company_id is 'The company the contact belongs to.';
comment on column public.notification_contacts.subject_id is 'The one subject this contact hears about. Empty = all of the company''s subjects.';
comment on column public.notification_contacts.channel is 'email or sms (text message).';
comment on column public.notification_contacts.address is 'The email address, or the mobile number in E.164 form (+1 and ten digits in the US).';
comment on column public.notification_contacts.time_zone is 'The contact''s time zone for the 9:30 AM send time. Empty = use the subject''s time zone.';
comment on column public.notification_contacts.sms_consent_at is 'When the person agreed to receive text messages. Required for sms contacts.';
comment on column public.notification_contacts.opted_out_at is 'When the person opted out (e.g. replied STOP). No reminders are sent after this.';
comment on column public.notification_contacts.created_at is 'When the contact was added.';

-- -----------------------------------------------------------------------------
-- reminder_deliveries: every reminder sent, so none is sent twice
-- -----------------------------------------------------------------------------
create table public.reminder_deliveries (
  id                  uuid primary key default gen_random_uuid(),
  company_id          uuid not null references public.companies (id) on delete cascade,
  subject_id          uuid not null,
  contact_id          uuid not null references public.notification_contacts (id) on delete cascade,
  requirement_id      text not null,
  lapse_on            date not null,
  days_before         integer not null check (days_before >= 0),
  channel             text not null check (channel in ('email', 'sms')),
  status              text not null check (status in ('sent', 'failed')),
  provider_message_id text,
  error               text check (error is null or length(error) <= 300),
  scheduled_for       timestamptz not null,
  created_at          timestamptz not null default now(),
  foreign key (company_id, subject_id) references public.subjects (company_id, id) on delete cascade
);
-- One successful send per contact, subject, requirement, lapse date and tier.
-- Failed attempts can be retried, so they are not part of this rule.
create unique index reminder_deliveries_once_idx
  on public.reminder_deliveries (contact_id, subject_id, requirement_id, lapse_on, days_before)
  where status = 'sent';
comment on table public.reminder_deliveries is 'A record of every reminder we tried to send. Used so nobody gets the same reminder twice, and as evidence that reminders went out.';
comment on column public.reminder_deliveries.id is 'Unique id for the delivery attempt.';
comment on column public.reminder_deliveries.company_id is 'The company the reminder was about.';
comment on column public.reminder_deliveries.subject_id is 'The subject whose requirement was coming due.';
comment on column public.reminder_deliveries.contact_id is 'Who it was sent to.';
comment on column public.reminder_deliveries.requirement_id is 'The rule pack requirement it was about, e.g. mi-afc.dcs.cpr.';
comment on column public.reminder_deliveries.lapse_on is 'The first local date the requirement is out of compliance (the day after the last good day, or the due date).';
comment on column public.reminder_deliveries.days_before is 'Which reminder tier this was, from the rule pack: 30, 14, 7 or 1 day before, or 0 for the expired alert.';
comment on column public.reminder_deliveries.channel is 'email or sms.';
comment on column public.reminder_deliveries.status is 'sent = the provider accepted it; failed = it did not (it will be retried).';
comment on column public.reminder_deliveries.provider_message_id is 'The id Resend or Twilio gave the message, to trace delivery problems.';
comment on column public.reminder_deliveries.error is 'A short error description when sending failed. Never contains the message text or address.';
comment on column public.reminder_deliveries.scheduled_for is 'When the reminder was due to go out (9:30 AM in the recipient''s time zone), stored in UTC.';
comment on column public.reminder_deliveries.created_at is 'When the attempt was made.';

-- -----------------------------------------------------------------------------
-- document_access_log: who opened which kept original, and how
-- -----------------------------------------------------------------------------
create table public.document_access_log (
  id          bigint generated always as identity primary key,
  company_id  uuid not null references public.companies (id) on delete cascade,
  document_id uuid not null,
  user_id     uuid not null references auth.users (id),
  action      text not null check (action in ('view', 'print', 'download')),
  accessed_at timestamptz not null default now(),
  foreign key (company_id, document_id) references public.documents (company_id, id) on delete cascade
);
comment on table public.document_access_log is 'Every time someone viewed, printed or downloaded a kept original (security baseline: a log of who viewed which document). Written by the server before the file is sent. Rows are never changed or deleted.';
comment on column public.document_access_log.id is 'Running number for the entry.';
comment on column public.document_access_log.company_id is 'The company the document belongs to.';
comment on column public.document_access_log.document_id is 'The document that was opened.';
comment on column public.document_access_log.user_id is 'The signed-in person who opened it.';
comment on column public.document_access_log.action is 'view, print or download.';
comment on column public.document_access_log.accessed_at is 'When it was opened.';

create trigger document_access_log_append_only before update or delete on public.document_access_log
  for each row execute function app.refuse_change();

-- -----------------------------------------------------------------------------
-- Self access: a person can see their own documents and statuses
-- -----------------------------------------------------------------------------
alter table public.subjects add column account_user_id uuid references auth.users (id) on delete set null;
comment on column public.subjects.account_user_id is 'The signed-in account of the person this subject is (an employee) or who runs it (a food truck operator). That account can read this subject''s own documents, credentials and statuses, and nothing else of the company. Set by the company''s owner or admin after inviting the person.';
create index subjects_account_idx on public.subjects (account_user_id) where account_user_id is not null;

create function app.is_subject_self(target_subject uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.subjects s
    where s.id = target_subject
      and s.account_user_id = (select auth.uid())
      and s.archived_at is null
  );
$$;
comment on function app.is_subject_self(uuid) is 'True when the signed-in user is linked to the given subject (it is them, or a truck they run) and the subject is not archived. Used by the "see your own records" policies.';
grant execute on function app.is_subject_self(uuid) to authenticated;

create index documents_subject_idx            on public.documents (company_id, subject_id, created_at desc);
create index documents_status_idx             on public.documents (status, created_at);
create index document_extractions_doc_idx     on public.document_extractions (company_id, document_id, created_at desc);
create index notification_contacts_company_idx on public.notification_contacts (company_id, subject_id);
create index reminder_deliveries_subject_idx  on public.reminder_deliveries (company_id, subject_id, requirement_id);

-- -----------------------------------------------------------------------------
-- The review guard: only a signed-in person can verify or reject an upload
-- -----------------------------------------------------------------------------
create function app.guard_document_review() returns trigger
language plpgsql set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
begin
  if new.status is distinct from old.status and new.status in ('verified', 'rejected') then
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
  elsif actor is not null and new.status is distinct from old.status then
    -- A person may not move an upload into any other status (for example
    -- back to awaiting_review after it was decided).
    raise exception 'people can only verify or reject uploads';
  end if;
  return new;
end;
$$;
comment on function app.guard_document_review() is 'Trigger function: refuses any attempt to verify or reject an upload unless a signed-in person does it to an upload awaiting review, and records who and when. Keeps the AI worker and the server from ever approving a document.';

create trigger documents_review_guard before update on public.documents
  for each row execute function app.guard_document_review();

-- Audit trail for the new customer tables (same function as phase 1).
create trigger audit_documents             after insert or update or delete on public.documents             for each row execute function app.write_audit();
create trigger audit_document_extractions  after insert or update or delete on public.document_extractions  for each row execute function app.write_audit();
create trigger audit_notification_contacts after insert or update or delete on public.notification_contacts for each row execute function app.write_audit();

-- Extractions are a record of what the worker said: never edited afterwards.
create trigger document_extractions_append_only before update or delete on public.document_extractions
  for each row execute function app.refuse_change();

-- -----------------------------------------------------------------------------
-- Row-level security
-- -----------------------------------------------------------------------------
alter table public.documents             enable row level security;
alter table public.document_extractions  enable row level security;
alter table public.notification_contacts enable row level security;
alter table public.reminder_deliveries   enable row level security;
alter table public.document_access_log   enable row level security;

-- documents: members read; owners/admins may update (only to review, see the
-- column grants and the trigger). Only the server creates or deletes them.
create policy documents_read   on public.documents for select to authenticated using (app.is_member(company_id));
create policy documents_review on public.documents for update to authenticated using (app.can_edit(company_id)) with check (app.can_edit(company_id));

-- document_extractions: members read. Only the server writes.
create policy extractions_read on public.document_extractions for select to authenticated using (app.is_member(company_id));

-- notification_contacts: members read; owners/admins manage.
create policy contacts_read  on public.notification_contacts for select to authenticated using (app.is_member(company_id));
create policy contacts_write on public.notification_contacts for all    to authenticated using (app.can_edit(company_id)) with check (app.can_edit(company_id));

-- reminder_deliveries: members read. Only the server writes.
create policy deliveries_read on public.reminder_deliveries for select to authenticated using (app.is_member(company_id));

-- document_access_log: owners/admins read their company's log; a person can
-- see who opened their own documents. Only the server writes.
create policy access_log_read on public.document_access_log for select to authenticated using (app.can_edit(company_id));
create policy access_log_self on public.document_access_log for select to authenticated
  using (exists (select 1 from public.documents d where d.id = document_id and app.is_subject_self(d.subject_id)));

-- "See your own records": read-only, for the person linked to a subject.
-- These add to the member policies (Postgres allows a row if any policy does).
create policy subjects_self_read    on public.subjects           for select to authenticated using (account_user_id = (select auth.uid()) and archived_at is null);
create policy documents_self_read   on public.documents          for select to authenticated using (app.is_subject_self(subject_id));
create policy credentials_self_read on public.credentials        for select to authenticated using (app.is_subject_self(subject_id));
create policy results_self_read     on public.evaluation_results for select to authenticated using (app.is_subject_self(subject_id));

-- -----------------------------------------------------------------------------
-- Privileges. A signed-in reviewer may change only the review columns of a
-- document; storage paths, hashes and scan results are the server's alone.
-- -----------------------------------------------------------------------------
revoke all on public.documents, public.document_extractions, public.notification_contacts, public.reminder_deliveries, public.document_access_log from anon;
grant select on public.document_access_log to authenticated;
grant select                                                       on public.documents             to authenticated;
grant update (status, reviewed_by, review_note, credential_id)     on public.documents             to authenticated;
grant select                                                       on public.document_extractions  to authenticated;
grant select, insert, update, delete                               on public.notification_contacts to authenticated;
grant select                                                       on public.reminder_deliveries   to authenticated;

-- -----------------------------------------------------------------------------
-- STORAGE (set up in the Supabase dashboard or a later migration, not here,
-- because the test database has no storage schema):
--   bucket "documents", private (public = false), 11 MB limit (10 MB plus
--   the encryption header), allowed type application/octet-stream (files
--   are stored encrypted).
--   No storage policies for signed-in users: only the server (service role)
--   reads or writes files. People see a file through a 5-minute link from
--   our server, which checks access, logs the view, then decrypts
--   (src/documents/access.ts).
-- -----------------------------------------------------------------------------
