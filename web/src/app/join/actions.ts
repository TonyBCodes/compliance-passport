/**
 * actions.ts (/join) — the two buttons on the invite "check this first"
 * page (/join/confirm) that change something:
 *   - switchAccountForInvite: log out but KEEP the invite, then go to
 *     sign up (with a link to log in) so the right person can accept it;
 *   - forgetInvite: drop the saved invite from this browser.
 * "Continue as me" is a plain link to /join/finish or /join/team/finish.
 */
'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { INVITE_COOKIE, TEAM_INVITE_COOKIE } from '@/lib/invite';

/** kindFrom — takes the form, returns 'team' or 'staff' from its "kind" field. */
function kindFrom(form: FormData): 'team' | 'staff' {
  return form.get('kind') === 'team' ? 'team' : 'staff';
}

/**
 * switchAccountForInvite — form field: kind. Logs the current person out.
 * The invite code stays in its own cookie (logging out only removes the
 * sign-in cookies), so after the right person signs up or logs in, /app
 * brings them back to the "check this first" page for the same invite.
 */
export async function switchAccountForInvite(form: FormData): Promise<void> {
  const supabase = await createClient();
  if (supabase) await supabase.auth.signOut();
  redirect(kindFrom(form) === 'team' ? '/signup?invited=team' : '/signup?invited=1');
}

/** forgetInvite — form field: kind. Removes that saved invite from this browser and goes to /app. */
export async function forgetInvite(form: FormData): Promise<void> {
  const name = kindFrom(form) === 'team' ? TEAM_INVITE_COOKIE : INVITE_COOKIE;
  (await cookies()).set(name, '', { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 0 });
  redirect('/app');
}
