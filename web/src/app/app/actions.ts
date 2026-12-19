/**
 * actions.ts — the dashboard's "do something" steps, run on the server:
 * set up a company, add homes and staff, record dates and trainings,
 * invite a worker (by email or by a link to copy), upload a document,
 * approve or reject an upload, undo an approval or change what it counts as.
 *
 * SAFETY RULES EVERY ACTION FOLLOWS
 *   - Reads and writes go through the signed-in person's own Supabase
 *     connection, so row-level security decides what they may touch. The
 *     checks here are for friendly messages, not the real protection.
 *   - The server key is used only for what the database reserves for the
 *     server (storing files, creating document rows, logging), and only
 *     after the person's own access has been checked.
 *   - Kinds, attributes, events, link types, credential types and sources
 *     are all checked against the company's rule pack (house rule 3).
 *   - Nothing typed is trusted as a rule; uploaded files are hostile
 *     (house rule 7) and go through the full phase 2 pipeline.
 *
 * Each form action takes (previous state, form data) and returns an
 * ActionState: { error } or { message } (or { link } for invites).
 */
'use server';

import { createHash, randomBytes } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { approveUpload, changeApproval, checkReviewedValues, rejectUpload, ReviewError, undoApproval } from '@engine-src/documents/review';
import { processUpload } from '@engine-src/documents/pipeline';
import { candidatesFor } from '@engine-src/extraction/candidates';
import { composeInviteEmail } from '@engine-src/invites/invite-email';
import { composeTeamInviteEmail, type TeamRole } from '@engine-src/invites/team-invite-email';
import type { LoadedPack } from '@engine/index';
import { getBrand } from '@/config/brand';
import { companyPack } from '@/lib/data/compliance';
import {
  ACTIVE_COMPANY_COOKIE,
  canEdit,
  getActiveMembership,
  getSession,
  SELF_STAFF_SKIPPED,
  selfAsStaffSkipped,
  type Membership,
  type Session,
} from '@/lib/data/workspace';
import { attributesFromForm, isIsoDateText, requiredProblems, timeZoneFor, type LinkTypeDef } from '@/lib/pack-forms';
import { companyDetailsFromForm } from '@/lib/company-details';
import { duplicateMessage, uniqueKeysFor, type UniqueKey } from '@/lib/unique-keys';
import { documentServices, documentSetup, ReviewRepository } from '@/lib/server/documents';
import { emailSender } from '@/lib/server/email';
import { reserveInviteEmail, sendContactConfirmation } from '@/lib/server/reminders';
import { TEAM_INVITE_COOKIE } from '@/lib/invite';
import { uploadLimitReason } from '@/lib/upload-limits';
import type { ActionState } from './action-state';

/** How long an invite link works. */
const INVITE_DAYS = 7;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** text — takes the form and a field name, returns its trimmed text ('' if absent). */
function text(form: FormData, name: string): string {
  return String(form.get(name) ?? '').trim();
}

/**
 * editor — takes nothing, returns the session, the active company, and the
 * company's rule pack, for an owner or admin. Returns an error message
 * instead when the person may not make changes.
 */
async function editor(): Promise<{ session: Session; membership: Membership; pack: LoadedPack } | { error: string }> {
  const session = await getSession();
  const membership = await getActiveMembership(session);
  if (!membership) return { error: 'Set up your company first.' };
  if (!canEdit(membership.role)) return { error: 'Your role is read-only. Ask an owner or admin to make this change.' };
  const chosen = await companyPack(session, membership.company_id);
  if (!chosen) return { error: 'Your company has no rule pack turned on yet.' };
  return { session, membership, pack: chosen.pack };
}

/**
 * loadSubject — takes the session, the active company and a subject id,
 * returns the subject's kind, time zone, name, answers (attributes) and
 * archived time, or null if the person cannot
 * see it in this company (row-level security hides other companies).
 */
async function loadSubject(session: Session, companyId: string, subjectId: string) {
  const { data } = await session.supabase
    .from('subjects')
    .select('id, kind, time_zone, display_name, attributes, archived_at')
    .eq('company_id', companyId)
    .eq('id', subjectId)
    .maybeSingle();
  return data as {
    id: string;
    kind: string;
    time_zone: string;
    display_name: string;
    attributes: Record<string, unknown>;
    archived_at: string | null;
  } | null;
}

/** sectionPath — takes a subject kind, returns its dashboard address (e.g. /app/staff). */
/**
 * setKeys — saves a record's duplicate-check fingerprints (see
 * lib/unique-keys.ts and the set_subject_keys database function).
 *
 * Takes the session, the pack, the record's kind and id, and the
 * fingerprints to keep (an empty list removes them all). Returns null when
 * saved, or the pack's plain-English message when another record already
 * has the same details (e.g. "Another current home in your company already
 * has this street address..."), or a general error.
 */
async function setKeys(session: Session, pack: LoadedPack, kind: string, subjectId: string, keys: UniqueKey[]): Promise<string | null> {
  const { error } = await session.supabase.rpc('set_subject_keys', { p_subject_id: subjectId, p_keys: keys });
  if (!error) return null;
  const rules = pack.pack.subject_kinds[kind]?.unique_by ?? [];
  return duplicateMessage(error.message, pack.pack.pack.id, kind, rules) ?? friendly(error.message);
}

/** keysFor — the fingerprints a record with these answers should have. */
function keysFor(pack: LoadedPack, kind: string, attributes: Record<string, unknown>): UniqueKey[] {
  return uniqueKeysFor(pack.pack.pack.id, kind, pack.pack.subject_kinds[kind]?.unique_by ?? [], attributes);
}

function sectionPath(kind: string): string {
  const s = getBrand().app.sections.find((x) => x.kind === kind);
  return s ? `/app/${s.path}` : '/app';
}

/** siteUrl — the site's own address, for links people copy (invites). */
async function siteUrl(): Promise<string> {
  if (process.env.NEXT_PUBLIC_SITE_URL) return process.env.NEXT_PUBLIC_SITE_URL.replace(/\/$/, '');
  // In production the address must come from the setting above, never from
  // the request's headers: an invite link built from a forged Host header
  // could point a real Docredi email at someone else's site.
  if (process.env.VERCEL_ENV === 'production') throw new Error('NEXT_PUBLIC_SITE_URL is not set');
  const h = await headers();
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? 'localhost:3000';
  const proto = h.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https');
  return `${proto}://${host}`;
}

/** The same email shape the database checks (notification_contacts). */
const EMAIL_SHAPE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/**
 * ownEmailFromForm — takes the form, returns the person's own email from
 * the "own_email" box (lower-cased, '' when left empty), or an error when
 * the box holds something that is not an email address.
 */
function ownEmailFromForm(form: FormData): { email: string } | { error: string } {
  const email = text(form, 'own_email').toLowerCase().slice(0, 254);
  if (email && !EMAIL_SHAPE.test(email)) return { error: 'Please enter a valid email address, or leave Email empty.' };
  return { email };
}

/**
 * saveOwnEmail — sets (or clears) the person's own email on a record.
 * Takes: the session, company, record id and the email ('' = remove it).
 * Returns an error message, or null.
 *
 * WHERE IT IS KEPT
 *   As one of the record's reminder contacts, marked is_subject_self (see
 *   migration 20261220000000_staff_own_email.sql). So the person gets
 *   reminders about their own requirements with no extra setup, and their
 *   invite can be emailed to them.
 *
 * THE CASES
 *   - empty box: the old own email (if any) is removed, so they stop
 *     getting reminders there.
 *   - the address is already one of this record's reminder emails: that
 *     row is marked as their own, rather than adding a second copy (which
 *     would send every reminder twice).
 *   - a new address: the old own email row is changed to the new address
 *     (keeping its id keeps the "already sent" history), or a row is added.
 */
async function saveOwnEmail(session: Session, companyId: string, subjectId: string, email: string): Promise<string | null> {
  const { data: existing, error: readError } = await session.supabase
    .from('notification_contacts')
    .select('id, address, is_subject_self')
    .eq('company_id', companyId)
    .eq('subject_id', subjectId)
    .eq('channel', 'email');
  if (readError) return friendly(readError.message);
  const rows = (existing ?? []) as { id: string; address: string; is_subject_self: boolean }[];
  const current = rows.find((r) => r.is_subject_self) ?? null;

  if (current && current.address === email) return null; // nothing changed

  if (!email) {
    if (!current) return null;
    const { error } = await session.supabase.from('notification_contacts').delete().eq('id', current.id);
    return error ? friendly(error.message) : null;
  }

  const sameAddress = rows.find((r) => r.address === email && !r.is_subject_self);
  if (sameAddress) {
    // Remove the old own email first: only one row per record may carry the flag.
    if (current) {
      const { error } = await session.supabase.from('notification_contacts').delete().eq('id', current.id);
      if (error) return friendly(error.message);
    }
    const { error } = await session.supabase.from('notification_contacts').update({ is_subject_self: true }).eq('id', sameAddress.id);
    return error ? friendly(error.message) : null;
  }

  if (current) {
    const { error } = await session.supabase.from('notification_contacts').update({ address: email }).eq('id', current.id);
    return error ? friendly(error.message) : null;
  }
  const { error } = await session.supabase.from('notification_contacts').insert({
    company_id: companyId,
    subject_id: subjectId,
    channel: 'email',
    address: email,
    // No time zone: reminders follow the home's zone (src/engine/subject-zone.ts).
    is_subject_self: true,
  });
  return error ? friendly(error.message) : null;
}

/**
 * unexpected — takes an error that was not a ReviewError and the sentence
 * to show instead; returns that sentence.
 *
 * Why (security audit, Dec 18, 2026 ET): these errors can carry database
 * or storage details (table names, constraint names, ids). Those help an
 * attacker map the system and mean nothing to a reviewer, so people see a
 * plain sentence and the details go to the server log only (never any
 * document content: the messages are our own code's or the database's).
 */
function unexpected(err: unknown, sentence: string): string {
  console.error('review action failed:', err instanceof Error ? err.message : String(err));
  return sentence;
}

/** friendly — turns a database error into plain English without internals. */
function friendly(message: string): string {
  // The database's daily invite limit (migration 20261222000000) writes
  // its own plain-English reason after "invite_limit: ".
  const limit = /invite_limit: (.+)$/.exec(message);
  if (limit) return limit[1]!.charAt(0).toUpperCase() + limit[1]!.slice(1) + '.';
  // create_company refuses someone already in a company (20261224000000).
  if (/already_member/.test(message)) return 'You already belong to a company. Ask its owner to invite others instead.';
  if (/row-level security|permission/i.test(message)) return 'You do not have permission to do that.';
  if (/duplicate key/i.test(message)) return 'That is already recorded.';
  return 'Something went wrong saving that. Please try again.';
}

// ---------------------------------------------------------------------------
// Company setup
// ---------------------------------------------------------------------------

/**
 * createCompany — sets up a new company with the signed-in person as owner
 * and turns on the brand's rule pack (e.g. Michigan AFC).
 * Form fields: name, plus the optional details (legal_name, phone,
 * mailing_street, mailing_city, mailing_region, mailing_postal_code,
 * approx_location_count). On success, goes to /app, which asks for the
 * first home next.
 */
export async function createCompany(_prev: ActionState, form: FormData): Promise<ActionState> {
  const session = await getSession();
  // Someone already in a company (any role), or linked to their own staff
  // record, never gets the setup form; this refuses a hand-made request
  // too. The database's create_company has the same rule for members
  // (migration 20261224000000), so this check is for a clear message.
  if (session.memberships.length > 0) {
    return { error: 'You already belong to a company. Ask its owner to invite others from Settings instead of making a second company.' };
  }
  if (session.selfLinks.length > 0) {
    return { error: 'Your login is linked to your own staff record. To manage a company, ask its owner to invite you from Settings.' };
  }
  const name = text(form, 'name').slice(0, 120);
  if (!name) return { error: 'Please enter your company name.' };

  // create_company makes the company and the owner membership in one step.
  const { data: companyId, error } = await session.supabase.rpc('create_company', { company_name: name });
  if (error || !companyId) return { error: friendly(error?.message ?? '') };

  const { error: packError } = await session.supabase
    .from('company_rule_packs')
    .insert({ company_id: companyId, pack_id: getBrand().app.rulePackId });
  if (packError) return { error: friendly(packError.message) };

  // The optional details. The new owner may update their own company
  // (companies_update policy). A failure here is not worth losing the
  // sign-up over: the details can be added later in Settings.
  await session.supabase.from('companies').update(companyDetailsFromForm(form)).eq('id', companyId);

  (await cookies()).set(ACTIVE_COMPANY_COOKIE, String(companyId), { httpOnly: true, sameSite: 'lax', secure: true, path: '/' });
  redirect('/app');
}

/**
 * renameCompany — changes the active company's name (for example after a
 * typo at sign-up, or when the business is renamed).
 * Form fields: name. Returns a success message or a friendly error.
 *
 * WHO MAY DO THIS: owners only. That is the database's rule (the
 * companies_update policy uses app.is_owner), so the check here only gives
 * admins and viewers a clear message; row-level security is the real lock.
 * Only the display name changes: the company's id, its data and everyone's
 * access stay exactly as they were.
 */
export async function renameCompany(_prev: ActionState, form: FormData): Promise<ActionState> {
  const session = await getSession();
  const membership = await getActiveMembership(session);
  if (!membership) return { error: 'Set up your company first.' };
  if (membership.role !== 'owner') return { error: 'Only an owner can change the company name.' };

  // Same 120-character limit as when the company was set up.
  const name = text(form, 'name').slice(0, 120);
  if (!name) return { error: 'Please enter your company name.' };
  if (name === membership.company_name) return { message: 'That is already the company name.' };

  // .select() asks for the changed row back, so we can tell "saved" from
  // "row-level security quietly matched nothing".
  const { data, error } = await session.supabase
    .from('companies')
    .update({ name })
    .eq('id', membership.company_id)
    .select('id');
  if (error) return { error: friendly(error.message) };
  if (!data || data.length === 0) return { error: 'You do not have permission to do that.' };

  // The name shows in the header and on every page, so refresh them all.
  revalidatePath('/app', 'layout');
  return { message: 'Company name saved.' };
}

/**
 * saveCompanyDetails — saves the active company's optional details (legal
 * name, phone, mailing address, rough number of homes) from Settings.
 * Owners only, like renaming (the database's companies_update policy is
 * the real lock). Blank boxes clear that detail.
 */
export async function saveCompanyDetails(_prev: ActionState, form: FormData): Promise<ActionState> {
  const session = await getSession();
  const membership = await getActiveMembership(session);
  if (!membership) return { error: 'Set up your company first.' };
  if (membership.role !== 'owner') return { error: 'Only an owner can change the company details.' };
  const { data, error } = await session.supabase
    .from('companies')
    .update(companyDetailsFromForm(form))
    .eq('id', membership.company_id)
    .select('id');
  if (error) return { error: friendly(error.message) };
  if (!data || data.length === 0) return { error: 'You do not have permission to do that.' };
  revalidatePath('/app/settings');
  return { message: 'Company details saved.' };
}

/** switchCompany — for people in several companies: remembers which one to show. Form field: company_id. */
export async function switchCompany(form: FormData): Promise<void> {
  const session = await getSession();
  const id = text(form, 'company_id');
  if (session.memberships.some((m) => m.company_id === id)) {
    (await cookies()).set(ACTIVE_COMPANY_COOKIE, id, { httpOnly: true, sameSite: 'lax', secure: true, path: '/' });
  }
  redirect('/app');
}

// ---------------------------------------------------------------------------
// Subjects: homes, staff...
// ---------------------------------------------------------------------------

/**
 * addSubject — adds a home, a staff member, etc.
 * Form fields: kind, display_name, attr:* (the pack's attributes),
 * link:<link_type> (subjects to link to), event:<event_type> (dates),
 * and optionally then=overview.
 * On success, opens the new record, or goes back to the Overview when the
 * form says then=overview (the first sign-in "add your first home" step,
 * so the owner lands on the getting-started list next).
 */
export async function addSubject(_prev: ActionState, form: FormData): Promise<ActionState> {
  const ctx = await editor();
  if ('error' in ctx) return ctx;

  const kind = text(form, 'kind');
  const result = await createSubject(ctx, kind, form, null);
  if ('error' in result) return result;

  revalidatePath('/app', 'layout');
  // Only the one fixed address '/app' is allowed here, never a typed one,
  // so this can't be used to send someone to another site.
  if (text(form, 'then') === 'overview') redirect('/app');
  redirect(`${sectionPath(kind)}/${result.id}`);
}

/**
 * addSelfAsStaff — the "Yes" answer to "Do you also work in your homes?"
 * (owner's ask, Dec 16, 2026 ET). Adds the signed-in owner or admin as one
 * of their own company's workers (the brand's inviteKind, e.g. a staff
 * member), linked to their own login.
 * Form fields: the same as adding a staff member (display_name, own_email,
 * attr:*, linkset:* and link:*, event:*). The kind is NOT read from the
 * form: it is always the brand's worker kind.
 * On success, goes back to the Overview.
 *
 * WHY LINK THE LOGIN
 *   Linking the record to their account (subjects.account_user_id, the
 *   same link an invite makes) means "My documents" shows their own
 *   requirements, and they can upload their own certificates, just like
 *   any worker. It is only ever their OWN account: the id comes from the
 *   checked sign-in token, never from the form.
 *
 * The same checks as any new staff member apply: the pack's required
 * answers (at least one role and one home), no duplicates, a valid email.
 */
export async function addSelfAsStaff(_prev: ActionState, form: FormData): Promise<ActionState> {
  const ctx = await editor();
  if ('error' in ctx) return ctx;
  const brandApp = getBrand().app;
  if (!brandApp.selfAsStaff) return { error: 'This is not available here.' };
  const kind = brandApp.inviteKind;

  // One record per person per company. Archived ones count too: if the
  // owner archived their own record, they can bring it back from the
  // archive instead of making a second copy.
  const { data: mine } = await ctx.session.supabase
    .from('subjects')
    .select('id')
    .eq('company_id', ctx.membership.company_id)
    .eq('kind', kind)
    .eq('account_user_id', ctx.session.userId)
    .limit(1);
  if (mine && mine.length > 0) return { error: 'You already have your own record here. Open it from the list to make changes.' };

  const result = await createSubject(ctx, kind, form, ctx.session.userId);
  if ('error' in result) return result;

  revalidatePath('/app', 'layout');
  redirect('/app');
}

/**
 * skipSelfAsStaff — the "No" answer to "Do you also work in your homes?".
 * Takes the form (no fields needed). Remembers the answer for the active
 * company and goes back to the Overview, so the question is not asked
 * again. They can still add themself later from the Staff page.
 *
 * WHERE THE ANSWER IS KEPT
 *   In the person's own sign-in profile (Supabase "user metadata"), as a
 *   short list of company ids. That needs no database change, follows them
 *   to every device, and is about them only. It is not a security setting:
 *   the worst a tampered list can do is show or hide this one question.
 *   The sign-in is then refreshed so the next page sees the new answer.
 */
export async function skipSelfAsStaff(): Promise<void> {
  const session = await getSession();
  const membership = await getActiveMembership(session);
  if (!membership) redirect('/app');
  const { data } = await session.supabase.auth.getUser();
  const meta = (data.user?.user_metadata ?? {}) as Record<string, unknown>;
  const skipped = selfAsStaffSkipped(meta);
  if (!skipped.includes(membership.company_id)) {
    // Keep the list short; 50 companies is far more than anyone needs.
    const next = [...skipped, membership.company_id].slice(-50);
    const { error } = await session.supabase.auth.updateUser({ data: { [SELF_STAFF_SKIPPED]: next } });
    if (!error) await session.supabase.auth.refreshSession();
  }
  redirect('/app');
}

/**
 * createSubject — the shared steps behind addSubject and addSelfAsStaff:
 * checks the form against the pack, saves the record, its duplicate-check
 * fingerprints, own email, links and dates.
 *
 * Takes:
 *   ctx            the editor's session, company and pack (from editor())
 *   kind           the kind of record (e.g. "home" or "person")
 *   form           the submitted form
 *   accountUserId  the login to link the record to: the signed-in person's
 *                  own id for "add myself", or null for everyone else
 *                  (they are linked later, by an invite they accept)
 * Returns the new record's id, or a friendly error. If a step after the
 * insert fails because of a duplicate, the half-made record is removed.
 */
async function createSubject(
  ctx: { session: Session; membership: Membership; pack: LoadedPack },
  kind: string,
  form: FormData,
  accountUserId: string | null,
): Promise<{ id: string } | { error: string }> {
  const { session, membership, pack } = ctx;
  const kindDef = pack.pack.subject_kinds[kind];
  if (!kindDef || !getBrand().app.sections.some((s) => s.kind === kind)) return { error: 'Unknown kind of record.' };
  const name = text(form, 'display_name').slice(0, 80);
  if (!name) return { error: 'Please enter a name.' };

  // The person's own email (only asked for on staff records). Checked
  // before saving anything, so a typo never leaves a half-made record.
  const isPerson = kind === getBrand().app.inviteKind;
  const own = isPerson ? ownEmailFromForm(form) : { email: '' };
  if ('error' in own) return own;

  // Check the pack's "required" answers (e.g. staff need at least one role
  // and at least one home) BEFORE saving anything, so a half-made record
  // is never left behind.
  const attributes = attributesFromForm(kindDef.attributes, form);
  const missing = await checkRequired(session, membership.company_id, pack, kind, attributes, form);
  if (missing) return { error: missing };

  const { data: created, error } = await session.supabase
    .from('subjects')
    .insert({
      company_id: membership.company_id,
      kind,
      display_name: name,
      attributes,
      // "Today" for this record is worked out in its own time zone (house
      // rule 8): the pack's zone, unless an answer picks another one (e.g.
      // a Michigan home in Gogebic County is on Central time).
      time_zone: timeZoneFor(kindDef.attributes, attributes, pack.pack.pack.time_zone) ?? pack.pack.pack.time_zone,
      // Only set for "add myself" (see addSelfAsStaff); otherwise empty.
      ...(accountUserId ? { account_user_id: accountUserId } : {}),
    })
    .select('id')
    .single();
  if (error || !created) return { error: friendly(error?.message ?? '') };

  // No duplicates (the pack's unique_by rules, e.g. one home per address).
  // The database is the referee, so two people saving at once cannot both
  // win. If this record clashes, remove it again so nothing half-made stays.
  const dupError = await setKeys(session, pack, kind, created.id, keysFor(pack, kind, attributes));
  if (dupError) {
    await session.supabase.from('subjects').delete().eq('id', created.id);
    return { error: dupError };
  }

  if (own.email) {
    const emailError = await saveOwnEmail(session, membership.company_id, created.id, own.email);
    if (emailError) return { error: emailError };
  }

  // Optional links (e.g. works at a home) and dates (e.g. hire date).
  const linkError = await saveLinks(session, membership.company_id, pack, kind, created.id, form);
  if (linkError) return { error: linkError };
  for (const [eventType, def] of Object.entries(pack.pack.events)) {
    if (def.subject_kind !== kind) continue;
    const date = text(form, `event:${eventType}`);
    if (!date) continue;
    if (!isIsoDateText(date)) return { error: 'Please enter dates as real calendar dates.' };
    await session.supabase.from('subject_events').insert({
      company_id: membership.company_id,
      subject_id: created.id,
      event_type: eventType,
      occurred_on: date,
      time_zone: pack.pack.pack.time_zone,
    });
  }
  return { id: created.id as string };
}

/**
 * checkRequired — takes the session, company, pack, kind of record, the
 * attributes about to be saved and the form; returns one error message
 * listing every required answer that is missing, or null when all is well.
 *
 * Which answers are required comes from the rule pack ("required: true" on
 * an attribute or link type; house rule 3). Only picked targets that really
 * are records of the right kind in this company count, the same test
 * saveLinks uses, so a made-up id cannot satisfy the rule.
 */
async function checkRequired(
  session: Session,
  companyId: string,
  pack: LoadedPack,
  kind: string,
  attributes: Record<string, unknown>,
  form: FormData,
): Promise<string | null> {
  const linkDefs: Record<string, LinkTypeDef> = {};
  const linkCounts: Record<string, number> = {};
  for (const [linkType, def] of Object.entries(pack.pack.link_types)) {
    if (def.from !== kind) continue;
    linkDefs[linkType] = def;
    if (!def.required) continue; // only required links need counting
    const wanted = form.getAll(`link:${linkType}`).map(String);
    if (wanted.length === 0) {
      linkCounts[linkType] = 0;
      continue;
    }
    const { data: targets } = await session.supabase
      .from('subjects')
      .select('id')
      .eq('company_id', companyId)
      .eq('kind', def.to)
      .in('id', wanted);
    linkCounts[linkType] = (targets ?? []).length;
  }
  const problems = requiredProblems(pack.pack.subject_kinds[kind]?.attributes ?? {}, attributes, linkDefs, linkCounts);
  return problems.length ? problems.join(' ') : null;
}

/**
 * saveLinks — sets which subjects a subject links to, for every link type
 * the pack declares from its kind (e.g. a person works_at homes). Ticked
 * boxes named link:<link_type> hold the target ids. Adds new links and
 * removes unticked ones. Returns an error message, or null.
 */
async function saveLinks(
  session: Session,
  companyId: string,
  pack: LoadedPack,
  kind: string,
  subjectId: string,
  form: FormData,
): Promise<string | null> {
  for (const [linkType, def] of Object.entries(pack.pack.link_types)) {
    if (def.from !== kind) continue;
    if (!form.has(`linkset:${linkType}`)) continue; // this form does not edit this link type
    const wanted = new Set(form.getAll(`link:${linkType}`).map(String));

    // Only targets of the right kind in this company count.
    const { data: targets } = await session.supabase.from('subjects').select('id').eq('company_id', companyId).eq('kind', def.to);
    const valid = new Set((targets ?? []).map((t) => t.id as string));
    const { data: existing } = await session.supabase
      .from('subject_links')
      .select('id, to_subject_id')
      .eq('company_id', companyId)
      .eq('from_subject_id', subjectId)
      .eq('link_type', linkType);

    const have = new Set((existing ?? []).map((l) => l.to_subject_id as string));
    const toRemove = (existing ?? []).filter((l) => !wanted.has(l.to_subject_id as string)).map((l) => l.id as string);
    const toAdd = [...wanted].filter((id) => valid.has(id) && !have.has(id));

    if (toRemove.length) {
      const { error } = await session.supabase.from('subject_links').delete().in('id', toRemove);
      if (error) return friendly(error.message);
    }
    if (toAdd.length) {
      const { error } = await session.supabase
        .from('subject_links')
        .insert(toAdd.map((to) => ({ company_id: companyId, from_subject_id: subjectId, to_subject_id: to, link_type: linkType })));
      if (error) return friendly(error.message);
    }
  }
  return null;
}

/**
 * updateSubject — changes a record's name, attributes (e.g. roles) and
 * links (e.g. which homes a person works at).
 * Form fields: subject_id, display_name, attr:*, linkset:*, link:*.
 */
export async function updateSubject(_prev: ActionState, form: FormData): Promise<ActionState> {
  const ctx = await editor();
  if ('error' in ctx) return ctx;
  const { session, membership, pack } = ctx;
  const subject = await loadSubject(session, membership.company_id, text(form, 'subject_id'));
  if (!subject) return { error: 'Record not found.' };
  const kindDef = pack.pack.subject_kinds[subject.kind];
  if (!kindDef) return { error: 'This kind of record is not in your rule pack.' };

  const name = text(form, 'display_name').slice(0, 80);
  if (!name) return { error: 'Please enter a name.' };

  // The same required answers apply when editing, so nobody can untick
  // every role or every home after the record is added.
  const attributes = attributesFromForm(kindDef.attributes, form);
  const missing = await checkRequired(session, membership.company_id, pack, subject.kind, attributes, form);
  if (missing) return { error: missing };

  // The person's own email, when this form shows the Email box.
  const isPerson = subject.kind === getBrand().app.inviteKind;
  const own = isPerson && form.has('own_email') ? ownEmailFromForm(form) : null;
  if (own && 'error' in own) return own;

  // No duplicates: save the new fingerprints FIRST, so a clash stops the
  // save before anything changes. Archived records keep none (a closed
  // home must not block a new owner), so only current ones are checked.
  if (!subject.archived_at) {
    const dupError = await setKeys(session, pack, subject.kind, subject.id, keysFor(pack, subject.kind, attributes));
    if (dupError) return { error: dupError };
  }

  // If an answer decides the time zone (e.g. a home's county), keep the
  // record's zone in step with it; otherwise leave the zone alone.
  const zone = timeZoneFor(kindDef.attributes, attributes, pack.pack.pack.time_zone);
  const { error } = await session.supabase
    .from('subjects')
    .update({ display_name: name, attributes, ...(zone ? { time_zone: zone } : {}) })
    .eq('id', subject.id);
  if (error) {
    // Put the old fingerprints back so they match the unchanged record.
    if (!subject.archived_at) await setKeys(session, pack, subject.kind, subject.id, keysFor(pack, subject.kind, subject.attributes));
    return { error: friendly(error.message) };
  }

  const linkError = await saveLinks(session, membership.company_id, pack, subject.kind, subject.id, form);
  if (linkError) return { error: linkError };

  if (own) {
    const emailError = await saveOwnEmail(session, membership.company_id, subject.id, own.email);
    if (emailError) return { error: emailError };
  }

  revalidatePath('/app', 'layout');
  return { message: 'Saved.' };
}

/**
 * setArchived — archives a record (left, closed, sold) or brings it back.
 * Archived records keep their history for audits, drop out of lists, and
 * their linked worker loses access. Form fields: subject_id, archive ("1" or "0").
 * Returns an error message, or nothing when done.
 *
 * Duplicate checks: archiving removes the record's fingerprints, so a
 * closed or sold home no longer blocks anyone from adding it. Restoring
 * puts them back first, and refuses if another current record now has the
 * same details (the pack's message says which).
 */
export async function setArchived(_prev: ActionState, form: FormData): Promise<ActionState> {
  const ctx = await editor();
  if ('error' in ctx) return ctx;
  const { session, membership, pack } = ctx;
  const subject = await loadSubject(session, membership.company_id, text(form, 'subject_id'));
  if (!subject) return { error: 'Record not found.' };
  const archive = text(form, 'archive') === '1';

  if (!archive) {
    const dupError = await setKeys(session, pack, subject.kind, subject.id, keysFor(pack, subject.kind, subject.attributes));
    if (dupError) return { error: `This record can't be restored. ${dupError}` };
  }
  const { error } = await session.supabase
    .from('subjects')
    .update({ archived_at: archive ? new Date().toISOString() : null })
    .eq('id', subject.id);
  if (error) return { error: friendly(error.message) };
  if (archive) await setKeys(session, pack, subject.kind, subject.id, []);

  revalidatePath('/app', 'layout');
  return {};
}

// ---------------------------------------------------------------------------
// Events and credentials
// ---------------------------------------------------------------------------

/**
 * addEvent — records a dated event (hire date, first independent shift,
 * last day...). Rule packs measure due dates from these.
 * Form fields: subject_id, event_type, occurred_on.
 */
export async function addEvent(_prev: ActionState, form: FormData): Promise<ActionState> {
  const ctx = await editor();
  if ('error' in ctx) return ctx;
  const { session, membership, pack } = ctx;
  const subject = await loadSubject(session, membership.company_id, text(form, 'subject_id'));
  if (!subject) return { error: 'Record not found.' };

  const eventType = text(form, 'event_type');
  const def = pack.pack.events[eventType];
  if (!def || def.subject_kind !== subject.kind) return { error: 'Please choose an event from the list.' };
  const date = text(form, 'occurred_on');
  if (!isIsoDateText(date)) return { error: 'Please enter a real date.' };

  const { error } = await session.supabase.from('subject_events').insert({
    company_id: membership.company_id,
    subject_id: subject.id,
    event_type: eventType,
    occurred_on: date,
    time_zone: subject.time_zone,
  });
  if (error) return { error: friendly(error.message) };
  revalidatePath('/app', 'layout');
  return { message: 'Date saved.' };
}

/** deleteEvent — removes a mistyped event. Form fields: event_id. */
export async function deleteEvent(form: FormData): Promise<void> {
  const ctx = await editor();
  if ('error' in ctx) return;
  await ctx.session.supabase.from('subject_events').delete().eq('company_id', ctx.membership.company_id).eq('id', text(form, 'event_id'));
  revalidatePath('/app', 'layout');
}

/**
 * recordCredential — an owner or admin records proof they hold in their own
 * files (for example a training sign-in sheet in the staff file), without
 * uploading anything.
 *
 * Only sources the rule pack marks "held_by: operator" may be used here,
 * and the pack's own checks (checkReviewedValues) decide whether that
 * source can prove that credential. A person entered it, so it counts as
 * "Reviewed by a person" (level 3), capped at the source's maximum.
 * Form fields: subject_id, credential_type, source_id, issuer_name, issued_on, expires_on.
 */
export async function recordCredential(_prev: ActionState, form: FormData): Promise<ActionState> {
  const ctx = await editor();
  if ('error' in ctx) return ctx;
  const { session, membership, pack } = ctx;
  const subject = await loadSubject(session, membership.company_id, text(form, 'subject_id'));
  if (!subject) return { error: 'Record not found.' };

  const sourceId = text(form, 'source_id');
  const source = pack.pack.sources.find((s) => s.id === sourceId);
  if (!source || source.held_by !== 'operator') return { error: 'Please choose one of your own records as the source.' };

  const values = {
    credential_type: text(form, 'credential_type'),
    issuer_name: text(form, 'issuer_name').slice(0, 120) || null,
    issued_on: text(form, 'issued_on') || null,
    expires_on: text(form, 'expires_on') || null,
    issuer_time_zone: subject.time_zone,
    source_id: sourceId,
  };
  let level: number;
  try {
    level = checkReviewedValues(pack, subject.kind, values);
  } catch (err) {
    if (err instanceof ReviewError) return { error: err.message };
    throw err;
  }
  if (!values.issued_on && !values.expires_on) return { error: 'Please enter the completion date (and the end date, if it has one).' };

  const { error } = await session.supabase.from('credentials').insert({
    company_id: membership.company_id,
    subject_id: subject.id,
    ...values,
    verification_level: level,
    review_status: 'verified',
    created_by: session.userId,
  });
  if (error) return { error: friendly(error.message) };
  revalidatePath('/app', 'layout');
  return { message: 'Recorded.' };
}

// ---------------------------------------------------------------------------
// Worker invites
// ---------------------------------------------------------------------------

/**
 * createInvite — makes a one-time link a worker opens to sign up (or log
 * in) and see their own records. The code is random (24 bytes); only its
 * SHA-256 fingerprint is stored, so the link can be shown or sent once.
 *
 * TWO WAYS TO DELIVER IT (form field "deliver")
 *   "email"  we email the link to the person's own email on their record.
 *            If emailing is not switched on, or the send fails, the link
 *            is shown to copy instead, so the admin is never stuck.
 *   "link"   (or missing) the link is shown once, with a Copy button, for
 *            the admin to send any way they like (text, in person...).
 * Form fields: subject_id, deliver. Returns { message } or { link, message }.
 */
export async function createInvite(_prev: ActionState, form: FormData): Promise<ActionState> {
  const ctx = await editor();
  if ('error' in ctx) return ctx;
  const { session, membership } = ctx;
  const subject = await loadSubject(session, membership.company_id, text(form, 'subject_id'));
  if (!subject || subject.kind !== getBrand().app.inviteKind) return { error: 'Invites are for staff records only.' };
  if (subject.archived_at) return { error: 'This record is archived.' };
  const byEmail = text(form, 'deliver') === 'email';

  // For email, look up the person's own email BEFORE making a code, so a
  // missing address does not leave an unused invite behind.
  let to: string | null = null;
  if (byEmail) {
    const { data: own } = await session.supabase
      .from('notification_contacts')
      .select('address')
      .eq('company_id', membership.company_id)
      .eq('subject_id', subject.id)
      .eq('is_subject_self', true)
      .maybeSingle();
    to = (own?.address as string | undefined) ?? null;
    if (!to) return { error: 'Add this person’s email under Details first, or make a link to copy.' };
  }

  const code = randomBytes(24).toString('base64url');
  const { data: invite, error } = await session.supabase
    .from('subject_invites')
    .insert({
      company_id: membership.company_id,
      subject_id: subject.id,
      code_hash: createHash('sha256').update(code, 'utf8').digest('hex'),
      created_by: session.userId,
      expires_at: new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000).toISOString(),
    })
    .select('id')
    .single();
  if (error || !invite) return { error: friendly(error?.message ?? '') };
  revalidatePath(`${sectionPath(subject.kind)}/${subject.id}`);
  const link = `${await siteUrl()}/join?code=${code}`;
  const copyMessage = `Copy this link and send it to ${subject.display_name}. It works once, for ${INVITE_DAYS} days.`;

  if (!byEmail || !to) return { link, message: copyMessage };

  const sender = emailSender();
  if (!sender) {
    return { link, message: `Emailing is not switched on yet, so copy this link and send it to ${subject.display_name} yourself. It works once, for ${INVITE_DAYS} days.` };
  }
  // Count this email against the daily caps first (security audit, Dec
  // 18, 2026 ET). If the cap is reached, the link is shown to copy instead.
  const refused = await reserveInviteEmail(membership.company_id, to);
  if (refused) return { link, message: `${refused} Copy this link and send it to ${subject.display_name} yourself. It works once, for ${INVITE_DAYS} days.` };
  const content = composeInviteEmail({
    personName: subject.display_name,
    companyName: membership.company_name,
    link,
    validDays: INVITE_DAYS,
    brand: getBrand().name,
  });
  try {
    // The invite's id is the idempotency key: a retried request can never
    // deliver the same invite twice.
    await sender.send({ to, ...content, idempotencyKey: `invite-${invite.id}` });
  } catch {
    // Never show provider details or the key; the link still works.
    return { link, message: `The email could not be sent just now. Copy this link and send it to ${subject.display_name} yourself. It works once, for ${INVITE_DAYS} days.` };
  }
  return { message: `Invite emailed to ${to}. The link in it works once, for ${INVITE_DAYS} days.` };
}

/**
 * unlinkLogin — removes the login link from a staff record, so that login
 * no longer sees the record as "My documents". Form fields: subject_id.
 *
 * Why: to undo a link made by mistake (owner's report, Dec 16, 2026: an
 * invite opened while the owner was logged in linked the owner's own
 * login), or when a person leaves. The login itself is not deleted, and a
 * new invite can be sent afterwards. The database allows owners and
 * admins to clear the link but never to point it at someone else
 * (app.guard_account_link, migration 20261222000000).
 */
export async function unlinkLogin(form: FormData): Promise<void> {
  const ctx = await editor();
  if ('error' in ctx) return;
  const subjectId = text(form, 'subject_id');
  const subject = await loadSubject(ctx.session, ctx.membership.company_id, subjectId);
  if (!subject) return;
  await ctx.session.supabase
    .from('subjects')
    .update({ account_user_id: null })
    .eq('company_id', ctx.membership.company_id)
    .eq('id', subjectId);
  revalidatePath('/app', 'layout');
}

/** cancelInvite — deletes an unused invite. Form fields: invite_id. */
export async function cancelInvite(form: FormData): Promise<void> {
  const ctx = await editor();
  if ('error' in ctx) return;
  await ctx.session.supabase.from('subject_invites').delete().eq('company_id', ctx.membership.company_id).eq('id', text(form, 'invite_id')).is('claimed_at', null);
  revalidatePath('/app', 'layout');
}

// ---------------------------------------------------------------------------
// Team invites: owners add admins and viewers (migration 20261224000000)
// ---------------------------------------------------------------------------

/**
 * owner — takes nothing, returns the session and active company for an
 * OWNER of that company, or an error message for anyone else. Managing who
 * is in the company is owners only, the same rule as the database
 * (company_invites policies, company_members update/delete policies).
 */
async function owner(): Promise<{ session: Session; membership: Membership } | { error: string }> {
  const session = await getSession();
  const membership = await getActiveMembership(session);
  if (!membership) return { error: 'Set up your company first.' };
  if (membership.role !== 'owner') return { error: 'Only an owner can manage who has access.' };
  return { session, membership };
}

/** teamRoleFromForm — takes the form, returns 'admin' or 'viewer' from its "role" field, or null for anything else. */
function teamRoleFromForm(form: FormData): TeamRole | null {
  const role = text(form, 'role');
  return role === 'admin' || role === 'viewer' ? role : null;
}

/**
 * createTeamInvite — an owner invites someone into the company as an admin
 * or a viewer. They must open the link and log in (or sign up) with the
 * same email address to join: the database checks that when they accept.
 *
 * Form fields: email, role ('admin' | 'viewer'), deliver ('email' | 'link',
 * set by whichever button was pressed).
 * Returns { message } when emailed, or { link, message } to copy.
 *
 * TWO WAYS TO DELIVER IT (the owner wants both, same as staff invites)
 *   "email"  we email the link to the address typed. If emailing is not
 *            switched on, or the send fails, the link is shown to copy.
 *   "link"   the link is shown once, with a Copy button, to send any way
 *            (text, chat). It still only works for the typed address.
 *
 * Older unaccepted invites for the same address are cancelled first, so
 * there is only ever one live link per person.
 */
export async function createTeamInvite(_prev: ActionState, form: FormData): Promise<ActionState> {
  const ctx = await owner();
  if ('error' in ctx) return ctx;
  const { session, membership } = ctx;

  const email = text(form, 'email').toLowerCase().slice(0, 254);
  if (!EMAIL_SHAPE.test(email)) return { error: 'Please enter the person’s email address.' };
  const role = teamRoleFromForm(form);
  if (!role) return { error: 'Please choose admin or viewer.' };
  if (email === session.email.toLowerCase()) return { error: 'That is your own email. You are already in this company.' };

  // Already a member? Say so instead of sending a pointless invite.
  const { data: team } = await session.supabase.rpc('list_company_members', { p_company: membership.company_id });
  const existing = ((team ?? []) as { email: string | null; role: string }[]).find((m) => (m.email ?? '').toLowerCase() === email);
  if (existing) return { error: `${email} is already in this company as ${existing.role === 'admin' ? 'an admin' : `a ${existing.role}`}.` };

  // One live invite per address: cancel any older unaccepted one.
  await session.supabase
    .from('company_invites')
    .delete()
    .eq('company_id', membership.company_id)
    .eq('email', email)
    .is('accepted_at', null);

  const code = randomBytes(24).toString('base64url');
  const { data: invite, error } = await session.supabase
    .from('company_invites')
    .insert({
      company_id: membership.company_id,
      email,
      role,
      code_hash: createHash('sha256').update(code, 'utf8').digest('hex'),
      created_by: session.userId,
      expires_at: new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000).toISOString(),
    })
    .select('id')
    .single();
  if (error || !invite) return { error: friendly(error?.message ?? '') };
  revalidatePath('/app/settings');

  const link = `${await siteUrl()}/join/team?code=${code}`;
  const roleWord = role === 'admin' ? 'an admin' : 'a viewer';
  const copyMessage = `Copy this link and send it to ${email}. They must log in or sign up with that address to join as ${roleWord}. It works once, for ${INVITE_DAYS} days.`;
  if (text(form, 'deliver') !== 'email') return { link, message: copyMessage };

  const sender = emailSender();
  if (!sender) return { link, message: `Emailing is not switched on yet. ${copyMessage}` };
  // Count this email against the daily caps first (security audit, Dec
  // 18, 2026 ET). If the cap is reached, the link is shown to copy instead.
  const refused = await reserveInviteEmail(membership.company_id, email);
  if (refused) return { link, message: `${refused} ${copyMessage}` };
  const content = composeTeamInviteEmail({
    companyName: membership.company_name,
    role,
    email,
    link,
    validDays: INVITE_DAYS,
    brand: getBrand().name,
  });
  try {
    // The invite's id is the idempotency key: a retried request can never
    // deliver the same invite twice.
    await sender.send({ to: email, ...content, idempotencyKey: `team-invite-${invite.id}` });
  } catch {
    // Never show provider details or the key; the link still works.
    return { link, message: `The email could not be sent just now. ${copyMessage}` };
  }
  return { message: `Invite emailed to ${email} to join as ${roleWord}. The link works once, for ${INVITE_DAYS} days.` };
}

/** cancelTeamInvite — an owner deletes an unaccepted team invite. Form fields: invite_id. */
export async function cancelTeamInvite(form: FormData): Promise<void> {
  const ctx = await owner();
  if ('error' in ctx) return;
  await ctx.session.supabase
    .from('company_invites')
    .delete()
    .eq('company_id', ctx.membership.company_id)
    .eq('id', text(form, 'invite_id'))
    .is('accepted_at', null);
  revalidatePath('/app/settings');
}

/**
 * changeMemberRole — an owner switches a member between admin and viewer.
 * Form fields: user_id, role. Returns a message or an error.
 * The database refuses changing an owner or making anyone an owner
 * (app.guard_member_change), so only admin <-> viewer is offered.
 */
export async function changeMemberRole(_prev: ActionState, form: FormData): Promise<ActionState> {
  const ctx = await owner();
  if ('error' in ctx) return ctx;
  const role = teamRoleFromForm(form);
  if (!role) return { error: 'Please choose admin or viewer.' };
  const { data, error } = await ctx.session.supabase
    .from('company_members')
    .update({ role })
    .eq('company_id', ctx.membership.company_id)
    .eq('user_id', text(form, 'user_id'))
    .neq('role', 'owner')
    .select('user_id');
  if (error) return { error: friendly(error.message) };
  if (!data || data.length === 0) return { error: 'That person could not be changed.' };
  revalidatePath('/app/settings');
  return { message: `Changed to ${role}.` };
}

/**
 * removeMember — an owner takes away a member's access to the company.
 * Form fields: user_id. Their login is not deleted; it just no longer
 * sees this company. Owners cannot be removed here (the database refuses).
 */
export async function removeMember(form: FormData): Promise<void> {
  const ctx = await owner();
  if ('error' in ctx) return;
  await ctx.session.supabase
    .from('company_members')
    .delete()
    .eq('company_id', ctx.membership.company_id)
    .eq('user_id', text(form, 'user_id'))
    .neq('role', 'owner');
  revalidatePath('/app/settings');
}

/**
 * forgetTeamInvite — removes a saved team invite code from this browser.
 * Used on the "this invite was sent to a different email" note, for
 * someone who does not want to switch logins.
 */
export async function forgetTeamInvite(): Promise<void> {
  (await cookies()).set(TEAM_INVITE_COOKIE, '', { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 0 });
  redirect('/app');
}

// ---------------------------------------------------------------------------
// Uploads and review
// ---------------------------------------------------------------------------

/**
 * uploadDocument — receives one file for a record and runs the phase 2
 * pipeline: file checks, virus scan, metadata removal, encryption, private
 * storage, then the date reader. The upload then waits for a person.
 *
 * Who may upload: an owner/admin of the record's company, or the worker
 * the record belongs to (their own documents). Checked as the person
 * first; the server key is used only after that.
 * Form fields: subject_id, file, intended_credential_type (optional: what
 * the uploader says the document is for; must be one of the pack's
 * credential types for this kind of record, or it is refused).
 */
export async function uploadDocument(_prev: ActionState, form: FormData): Promise<ActionState> {
  const setup = documentSetup();
  if (!setup.ready) return { error: 'Uploads are not switched on yet. Your administrator is setting up secure storage and virus scanning.' };

  const session = await getSession();
  const subjectId = text(form, 'subject_id');
  // Reading the subject as the person: row-level security returns it only
  // to members of its company or to the worker it belongs to.
  const { data: subject } = await session.supabase
    .from('subjects')
    .select('id, company_id, kind, account_user_id, archived_at')
    .eq('id', subjectId)
    .maybeSingle();
  if (!subject || subject.archived_at) return { error: 'Record not found.' };
  const membership = session.memberships.find((m) => m.company_id === subject.company_id);
  const isSelf = subject.account_user_id === session.userId;
  if (!isSelf && !(membership && canEdit(membership.role))) return { error: 'You can upload only your own documents.' };

  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) return { error: 'Please choose a file.' };

  const chosen = await companyPack(session, subject.company_id as string);
  if (!chosen) return { error: 'This company has no rule pack turned on yet.' };
  const candidates = candidatesFor(chosen.pack, subject.kind as string);

  // "What is this for?" is optional, but if given it must be one of the
  // pack's own types (the form only offers those; this stops a crafted
  // request from saving anything else).
  const intended = text(form, 'intended_credential_type') || null;
  if (intended && !candidates.some((c) => c.credential_type === intended)) {
    return { error: 'Please choose what the document is for from the list.' };
  }

  const services = documentServices();

  // Daily limits (security audit, Dec 18, 2026 ET): each upload costs a
  // virus scan and, with the AI reader on, a Claude call. Counted with the
  // server connection because a worker cannot see other people's uploads,
  // and only AFTER the person's own access was checked above.
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const [mine, theirs] = await Promise.all([
    services.server.from('documents').select('id', { count: 'exact', head: true }).eq('uploaded_by', session.userId).gte('created_at', since),
    services.server.from('documents').select('id', { count: 'exact', head: true }).eq('company_id', subject.company_id as string).gte('created_at', since),
  ]);
  // If the count itself fails, refuse rather than skip the limit.
  if (mine.error || theirs.error) return { error: 'Uploads are busy right now. Please try again in a minute.' };
  const limited = uploadLimitReason({ person: mine.count ?? 0, company: theirs.count ?? 0 });
  if (limited) return { error: limited };

  const { document } = await processUpload(
    services,
    {
      company_id: subject.company_id as string,
      subject_id: subject.id as string,
      uploaded_by: session.userId,
      claimed_type: file.type || null,
      bytes: new Uint8Array(await file.arrayBuffer()),
      intended_credential_type: intended,
    },
    candidates,
  );

  revalidatePath('/app', 'layout');
  if (document.status === 'awaiting_review') return { message: 'Uploaded. It will count once an administrator checks it.' };
  return { error: document.rejection_reason ?? 'The file could not be accepted.' };
}

/**
 * approveDocument — a person accepts an upload after checking (and
 * correcting) the dates. Creates a verified credential through the
 * person's own connection (see ReviewRepository).
 * Form fields: document_id, credential_type, source_id, issuer_name,
 * issued_on, expires_on, sensitive ("on" if an ID or account number is
 * visible), note.
 */
export async function approveDocument(_prev: ActionState, form: FormData): Promise<ActionState> {
  const ctx = await editor();
  if ('error' in ctx) return ctx;
  const { session, membership, pack } = ctx;
  if (!documentSetup().ready) return { error: 'Uploads are not switched on yet.' };
  const services = documentServices();

  const documentId = text(form, 'document_id');
  const doc = await services.repo.getDocument(documentId);
  if (!doc || doc.company_id !== membership.company_id) return { error: 'Document not found.' };
  const subject = await loadSubject(session, membership.company_id, doc.subject_id);
  if (!subject) return { error: 'Record not found.' };

  try {
    await approveUpload(
      { repo: new ReviewRepository(services.server, session.supabase), store: services.store },
      {
        documentId,
        reviewerUserId: session.userId,
        pack,
        subjectKind: subject.kind,
        values: reviewedValuesFrom(form, subject.time_zone),
        sensitiveNumbersVisible: form.get('sensitive') === 'on',
        note: text(form, 'note').slice(0, 500) || undefined,
      },
    );
    revalidatePath('/app', 'layout');
  } catch (err) {
    if (err instanceof ReviewError) return { error: err.message };
    return { error: unexpected(err, 'Could not approve this document. Please try again.') };
  }
  redirect('/app/review?done=approved');
}

/**
 * rejectDocument — a person refuses an upload (wrong document, unreadable,
 * looks altered). The file is deleted. Form fields: document_id, reason.
 */
export async function rejectDocument(_prev: ActionState, form: FormData): Promise<ActionState> {
  const ctx = await editor();
  if ('error' in ctx) return ctx;
  const { session, membership } = ctx;
  if (!documentSetup().ready) return { error: 'Uploads are not switched on yet.' };
  const services = documentServices();

  const documentId = text(form, 'document_id');
  const doc = await services.repo.getDocument(documentId);
  if (!doc || doc.company_id !== membership.company_id) return { error: 'Document not found.' };
  const reason = text(form, 'reason');
  if (!reason) return { error: 'Please say why, so the person knows what to upload instead.' };

  try {
    await rejectUpload({ repo: new ReviewRepository(services.server, session.supabase), store: services.store }, { documentId, reviewerUserId: session.userId, reason });
  } catch (err) {
    if (err instanceof ReviewError) return { error: err.message };
    return { error: unexpected(err, 'Could not reject this document. Please try again.') };
  }
  revalidatePath('/app', 'layout');
  redirect('/app/review?done=rejected');
}

/**
 * reviewedValuesFrom — takes the review form and the record's time zone,
 * returns the values the reviewer confirmed. Shared by approve and change.
 */
function reviewedValuesFrom(form: FormData, timeZone: string) {
  return {
    credential_type: text(form, 'credential_type'),
    issuer_name: text(form, 'issuer_name').slice(0, 120) || null,
    issued_on: text(form, 'issued_on') || null,
    expires_on: text(form, 'expires_on') || null,
    issuer_time_zone: timeZone,
    source_id: text(form, 'source_id'),
  };
}

/**
 * undoDocumentApproval — takes back an approval made by mistake (owner
 * ask, Dec 18, 2026 ET). The record it created stops counting at once and
 * the upload goes back to the review queue (see undoApproval in
 * src/documents/review.ts). Owners and admins only.
 * Form fields: document_id, reason.
 */
export async function undoDocumentApproval(_prev: ActionState, form: FormData): Promise<ActionState> {
  const ctx = await editor();
  if ('error' in ctx) return ctx;
  const { session, membership } = ctx;
  if (!documentSetup().ready) return { error: 'Uploads are not switched on yet.' };
  const services = documentServices();

  const documentId = text(form, 'document_id');
  const doc = await services.repo.getDocument(documentId);
  if (!doc || doc.company_id !== membership.company_id) return { error: 'Document not found.' };

  try {
    await undoApproval(
      { repo: new ReviewRepository(services.server, session.supabase), store: services.store },
      { documentId, reviewerUserId: session.userId, reason: text(form, 'reason').slice(0, 300) },
    );
  } catch (err) {
    if (err instanceof ReviewError) return { error: err.message };
    return { error: unexpected(err, 'Could not undo this approval. Please try again.') };
  }
  revalidatePath('/app', 'layout');
  // Straight back to the same upload, now waiting for review again.
  redirect(`/app/review/${documentId}?done=undone`);
}

/**
 * changeDocumentApproval — moves an approved upload to another
 * requirement, or fixes its dates, in one step (see changeApproval in
 * src/documents/review.ts). Owners and admins only.
 * Form fields: the same as approveDocument.
 */
export async function changeDocumentApproval(_prev: ActionState, form: FormData): Promise<ActionState> {
  const ctx = await editor();
  if ('error' in ctx) return ctx;
  const { session, membership, pack } = ctx;
  if (!documentSetup().ready) return { error: 'Uploads are not switched on yet.' };
  const services = documentServices();

  const documentId = text(form, 'document_id');
  const doc = await services.repo.getDocument(documentId);
  if (!doc || doc.company_id !== membership.company_id) return { error: 'Document not found.' };
  const subject = await loadSubject(session, membership.company_id, doc.subject_id);
  if (!subject) return { error: 'Record not found.' };

  try {
    await changeApproval(
      { repo: new ReviewRepository(services.server, session.supabase), store: services.store },
      {
        documentId,
        reviewerUserId: session.userId,
        pack,
        subjectKind: subject.kind,
        values: reviewedValuesFrom(form, subject.time_zone),
        sensitiveNumbersVisible: form.get('sensitive') === 'on',
        note: text(form, 'note').slice(0, 500) || undefined,
      },
    );
  } catch (err) {
    if (err instanceof ReviewError) return { error: err.message };
    return { error: unexpected(err, 'Could not change this approval. Please try again.') };
  }
  revalidatePath('/app', 'layout');
  redirect(`/app/review/${documentId}?done=changed`);
}

// ---------------------------------------------------------------------------
// Reminder contacts
// ---------------------------------------------------------------------------

/**
 * addContact — adds an email address that gets reminders: for one record
 * (subject_id set, e.g. the worker themself) or for the whole company
 * (e.g. the office). Text messages come later, with a consent step (US law).
 * Form fields: email, subject_id (optional).
 *
 * CONFIRMATION (owner's rule, Dec 16, 2026 ET)
 *   The database decides whether the new address starts confirmed (a
 *   company login's email does). Any other address is sent a "please
 *   confirm" email straight away, and gets no reminders until its owner
 *   clicks "Yes". Reminders now follow each home's time zone, so no time
 *   zone is saved on the contact.
 */
export async function addContact(_prev: ActionState, form: FormData): Promise<ActionState> {
  const ctx = await editor();
  if ('error' in ctx) return ctx;
  const { session, membership } = ctx;
  const email = text(form, 'email').toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { error: 'Please enter a valid email address.' };
  const subjectId = text(form, 'subject_id') || null;
  if (subjectId && !(await loadSubject(session, membership.company_id, subjectId))) return { error: 'Record not found.' };

  const { data, error } = await session.supabase
    .from('notification_contacts')
    .insert({ company_id: membership.company_id, subject_id: subjectId, channel: 'email', address: email })
    .select('id, confirmed_at, opted_out_at')
    .single();
  if (error || !data) return { error: friendly(error?.message ?? '') };
  revalidatePath('/app', 'layout');
  if (data.opted_out_at) return { message: 'Saved, but this address asked not to get your reminders, so none will be sent to it.' };
  if (data.confirmed_at) return { message: 'Reminder email added.' };

  const result = await sendContactConfirmation(data.id as string);
  return result.sent
    ? { message: 'Added. We emailed this address a link to confirm; reminders start once they click it.' }
    : { message: `Added, but it needs confirming before reminders go out. ${result.message}` };
}

/**
 * resendConfirmation — emails an unconfirmed address its confirmation link
 * again. Form fields: contact_id. Owners and admins only; the database's
 * daily caps (2 per address, 25 per company) still apply.
 */
export async function resendConfirmation(_prev: ActionState, form: FormData): Promise<ActionState> {
  const ctx = await editor();
  if ('error' in ctx) return ctx;
  // Read through the person's own connection first: row-level security
  // proves the contact belongs to a company they may manage.
  const { data: contact } = await ctx.session.supabase
    .from('notification_contacts')
    .select('id')
    .eq('company_id', ctx.membership.company_id)
    .eq('id', text(form, 'contact_id'))
    .maybeSingle();
  if (!contact) return { error: 'Contact not found.' };
  const result = await sendContactConfirmation(contact.id as string);
  return result.sent ? { message: 'Confirmation email sent.' } : { error: result.message };
}

/** removeContact — deletes a reminder contact. Form fields: contact_id. */
export async function removeContact(form: FormData): Promise<void> {
  const ctx = await editor();
  if ('error' in ctx) return;
  await ctx.session.supabase.from('notification_contacts').delete().eq('company_id', ctx.membership.company_id).eq('id', text(form, 'contact_id'));
  revalidatePath('/app', 'layout');
}
