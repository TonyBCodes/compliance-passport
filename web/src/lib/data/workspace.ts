/**
 * workspace.ts — answers "who is signed in, and what may they see?" for
 * every dashboard page.
 *
 * Every read here goes through Supabase AS THE SIGNED-IN USER, so the
 * database's row-level security decides what comes back. This code never
 * widens access; at most it hides buttons a person could not use anyway.
 *
 * Two kinds of people use the dashboard:
 *   - members of a company (owner, admin or viewer), who manage it, and
 *   - workers linked to their own record (subjects.account_user_id), who
 *     see only their own documents and statuses (the "My documents" page).
 * One account can be both.
 */
import 'server-only';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { createClient } from '@/lib/supabase/server';

/** The roles in company_members.role. */
export type Role = 'owner' | 'admin' | 'viewer';

/** A company the signed-in user is a member of. */
export interface Membership {
  company_id: string;
  company_name: string;
  role: Role;
}

/** A record (subject) the signed-in user is linked to as "themself". */
export interface SelfLink {
  subject_id: string;
  company_id: string;
  display_name: string;
  kind: string;
}

/** Everything a page needs to know about the visitor. */
export interface Session {
  supabase: NonNullable<Awaited<ReturnType<typeof createClient>>>;
  userId: string;
  email: string;
  /** The company name they typed at sign-up, used to pre-fill setup. */
  signupCompanyName: string;
  memberships: Membership[];
  selfLinks: SelfLink[];
  /** Companies where they answered "No" to "Do you also work in your homes?". */
  selfAsStaffSkipped: string[];
}

/** Cookie that remembers which company an owner of several is looking at. */
export const ACTIVE_COMPANY_COOKIE = 'docredi_company';

/**
 * getSession — takes nothing, returns the signed-in visitor's Session.
 * Sends signed-out visitors to /login (proxy.ts does too; pages never rely
 * on one guard alone).
 */
export async function getSession(): Promise<Session> {
  const supabase = await createClient();
  if (!supabase) redirect('/login');

  // getClaims() checks the sign-in token is genuine before we trust it.
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (!claims?.sub) redirect('/login?next=/app');

  const meta = (claims.user_metadata ?? {}) as Record<string, unknown>;

  // Companies this user belongs to, with each company's name.
  const { data: memberRows, error: memberError } = await supabase
    .from('company_members')
    .select('company_id, role, created_at, companies(name)')
    .eq('user_id', claims.sub)
    .order('created_at', { ascending: true });
  if (memberError) throw new Error(`Could not load your companies: ${memberError.message}`);

  // Records this user is linked to as themself (row-level security already
  // limits subjects to their own when they are not a member).
  const { data: selfRows, error: selfError } = await supabase
    .from('subjects')
    .select('id, company_id, display_name, kind')
    .eq('account_user_id', claims.sub)
    .is('archived_at', null);
  if (selfError) throw new Error(`Could not load your records: ${selfError.message}`);

  return {
    supabase,
    userId: claims.sub,
    email: typeof claims.email === 'string' ? claims.email : '',
    signupCompanyName: typeof meta.company_name === 'string' ? meta.company_name : '',
    memberships: (memberRows ?? []).map((m) => ({
      company_id: m.company_id as string,
      role: m.role as Role,
      company_name: companyName(m.companies),
    })),
    selfLinks: (selfRows ?? []).map((s) => ({
      subject_id: s.id as string,
      company_id: s.company_id as string,
      display_name: s.display_name as string,
      kind: s.kind as string,
    })),
    selfAsStaffSkipped: selfAsStaffSkipped(meta),
  };
}

/**
 * Where a "No" to "Do you also work in your homes?" is remembered: a list
 * of company ids in the person's own sign-in profile (Supabase user
 * metadata). See skipSelfAsStaff in app/app/actions.ts for why.
 */
export const SELF_STAFF_SKIPPED = 'self_staff_skipped';

/**
 * selfAsStaffSkipped — takes a person's user metadata, returns the ids of
 * the companies where they answered "No" (an empty list when there are
 * none, or when the value is not a list of text).
 */
export function selfAsStaffSkipped(meta: Record<string, unknown>): string[] {
  const value = meta[SELF_STAFF_SKIPPED];
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

/**
 * companyName — takes the "companies(name)" part of a query result (which
 * Supabase may give as an object or a one-item list), returns the name.
 */
function companyName(value: unknown): string {
  const row = Array.isArray(value) ? value[0] : value;
  return row && typeof row === 'object' && 'name' in row ? String((row as { name: unknown }).name) : 'Your company';
}

/**
 * getActiveMembership — takes a Session, returns the company the person is
 * working in now: the one in the ACTIVE_COMPANY_COOKIE if they still
 * belong to it, otherwise their first (oldest) company, or null if they
 * belong to none.
 */
export async function getActiveMembership(session: Session): Promise<Membership | null> {
  if (session.memberships.length === 0) return null;
  const chosen = (await cookies()).get(ACTIVE_COMPANY_COOKIE)?.value;
  return session.memberships.find((m) => m.company_id === chosen) ?? session.memberships[0]!;
}

/**
 * requireMembership — like getActiveMembership, but for pages that only
 * members may open. Sends everyone else to /app, which shows them the
 * right place (setup, or their own documents).
 */
export async function requireMembership(): Promise<{ session: Session; membership: Membership }> {
  const session = await getSession();
  const membership = await getActiveMembership(session);
  if (!membership) redirect('/app');
  return { session, membership };
}

/** canEdit — takes a role, returns true for owners and admins (same rule as app.can_edit in the database). */
export function canEdit(role: Role): boolean {
  return role === 'owner' || role === 'admin';
}
