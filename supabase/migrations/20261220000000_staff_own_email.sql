-- 20261220000000_staff_own_email.sql
--
-- WHAT THIS IS FOR
--   Lets an owner or admin save a staff member's OWN email address on
--   their record, so that:
--     1. the sign-in invite can be emailed straight to them (the copy-a-link
--        option stays, for people without email or for texting the link), and
--     2. renewal reminders about their own cards go to them, as well as to
--        whoever else the company lists.
--
-- WHY A FLAG ON notification_contacts, AND NOT A NEW "email" COLUMN ON subjects
--   Reminders are already sent to rows of notification_contacts, and the
--   record of sent reminders (reminder_deliveries) points at those rows so
--   nobody gets the same reminder twice. Saving the person's own email as
--   one of those rows, marked "this is the person themself", means the
--   reminder job needs no change at all to reach them, and there is only
--   one place an address is kept (house rule 5: hold less data).
--
--   The flag tells the app which of a record's reminder emails is the
--   person's own: that is the one the invite goes to, and the one the
--   "Email" box on the staff form shows and edits.
--
-- WHO CAN SEE AND CHANGE IT
--   Unchanged: the existing notification_contacts policies. Members of the
--   company can read; owners and admins can change. Another company can
--   see nothing (tested in tests/db/staff-own-email.test.ts).

alter table public.notification_contacts
  add column is_subject_self boolean not null default false;

comment on column public.notification_contacts.is_subject_self is
  'True when this is the person''s own address (e.g. a staff member''s own email), entered on their record. Their sign-in invite is emailed here, and they get reminders about their own requirements. At most one per record, and only on a contact tied to a record.';

-- The person's own address must belong to a record (not company-wide) and,
-- for now, be an email (texts need a consent step first: US law).
alter table public.notification_contacts
  add constraint notification_contacts_self_needs_subject
  check (not is_subject_self or (subject_id is not null and channel = 'email'));

-- At most one "own email" per record, so the app always knows which
-- address the invite goes to.
create unique index notification_contacts_one_self_idx
  on public.notification_contacts (subject_id)
  where is_subject_self;
