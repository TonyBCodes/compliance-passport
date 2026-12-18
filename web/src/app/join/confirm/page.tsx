/**
 * page.tsx (/join/confirm?kind=staff|team) — the "check this first" page
 * for an invite link opened by someone who is already logged in.
 *
 * WHY (owner's report, Dec 16, 2026 ~10:57 PM ET)
 *   Opening an invite link used to accept it straight away with whatever
 *   login was open in that browser. The owner opened a staff invite on
 *   their own computer and their own login got linked to the staff
 *   record. Now the page says who is logged in and who the invite is for,
 *   and the person chooses:
 *     - "Continue as <me>"                 -> accept with this login
 *     - "Log out and use another account"  -> keep the invite, switch login
 *     - "Forget this invite"               -> drop it from this browser
 *
 * The invite's details come from preview_subject_invite /
 * preview_company_invite (migration 20261225000000), which answer only
 * for a live code. A team invite shows the invited address with most of
 * its name hidden, and warns when it is clearly not this login's.
 */
import Link from 'next/link';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { AuthShell } from '@/components/auth/AuthShell';
import { buttonClass, Notice } from '@/components/app/ui';
import { createClient } from '@/lib/supabase/server';
import { INVITE_COOKIE, looksLikeInviteCode, TEAM_INVITE_COOKIE } from '@/lib/invite';
import { emailHint } from '@/lib/email-hint';
import { forgetInvite, switchAccountForInvite } from '../actions';

export const metadata: Metadata = { title: 'Check this invite' };
export const dynamic = 'force-dynamic';

/**
 * ConfirmInvitePage — takes the address's query (kind=team for a team
 * invite, anything else = staff invite; wrong=1 when accepting just failed
 * because the login's email is not the invited one; linked=1 when it
 * failed because this login already has its own record in that company).
 * Returns the page.
 */
export default async function ConfirmInvitePage({ searchParams }: { searchParams: Promise<{ kind?: string; wrong?: string; linked?: string }> }) {
  const query = await searchParams;
  const kind = query.kind === 'team' ? 'team' : 'staff';
  const code = (await cookies()).get(kind === 'team' ? TEAM_INVITE_COOKIE : INVITE_COOKIE)?.value;
  if (!looksLikeInviteCode(code)) redirect('/app');

  const supabase = await createClient();
  const { data } = supabase ? await supabase.auth.getClaims() : { data: null };
  const email = typeof data?.claims?.email === 'string' ? data.claims.email : '';
  // Not logged in: nothing to check; the finish step sends them to log in.
  if (!supabase || !data?.claims) redirect(kind === 'team' ? '/signup?invited=team' : '/signup?invited=1');

  // What the invite is for (no row = not valid, used or expired).
  let what: React.ReactNode = null;
  let mismatch = query.wrong === '1';
  let alreadyLinked = query.linked === '1';
  if (kind === 'team') {
    const { data: rows } = await supabase.rpc('preview_company_invite', { invite_code: code });
    const inv = (rows as { company_name: string; role: string; email_hint: string }[] | null)?.[0];
    if (inv) {
      // The hint hides most of the name, so only an obvious difference can
      // be spotted here; the database does the exact check on accepting.
      if (emailHint(email) !== inv.email_hint) mismatch = true;
      what = (
        <>
          <strong>{inv.company_name}</strong> invited <strong>{inv.email_hint}</strong> to join their team as {inv.role === 'admin' ? 'an admin' : 'a viewer'}.
        </>
      );
    }
  } else {
    const { data: rows } = await supabase.rpc('preview_subject_invite', { invite_code: code });
    const inv = (rows as { company_name: string; person_name: string; already_linked: boolean }[] | null)?.[0];
    if (inv) {
      // This login already has its own record in that company: one login
      // can be linked to only one person per company, so accepting would be
      // refused (migration 20261225000000).
      if (inv.already_linked) alreadyLinked = true;
      what = (
        <>
          <strong>{inv.company_name}</strong> invited <strong>{inv.person_name}</strong> to see their own records.
        </>
      );
    }
  }

  const finish = kind === 'team' ? '/join/team/finish' : '/join/finish';
  return (
    <AuthShell title="Check this invite" subtitle={<>You are logged in as <strong>{email || 'an account'}</strong>.</>}>
      <div className="space-y-5 text-sm">
        {what ? (
          <>
            <p className="text-slate-700">{what}</p>
            {alreadyLinked ? (
              <Notice tone="warn">
                Your login already has its own staff record in this company, and one login can only be one person. If this invite is for someone
                else, log out so they can sign up with their own account.
              </Notice>
            ) : mismatch ? (
              <Notice tone="warn">This invite was sent to a different email address. Log out and use the invited account to accept it.</Notice>
            ) : (
              <p className="text-slate-600">If that is not you, log out and use the right account. The invite stays saved on this browser.</p>
            )}
            <div className="flex flex-col gap-2">
              {!mismatch && !alreadyLinked ? (
                <Link href={finish} className={buttonClass.primary}>
                  Continue as {email || 'me'}
                </Link>
              ) : null}
              <form action={switchAccountForInvite}>
                <input type="hidden" name="kind" value={kind} />
                <button className={`${mismatch || alreadyLinked ? buttonClass.primary : buttonClass.quiet} w-full`}>Log out and use another account</button>
              </form>
            </div>
          </>
        ) : (
          <Notice tone="error">This invite link is not valid, was already used, or has expired. Ask whoever sent it for a new one.</Notice>
        )}
        <form action={forgetInvite}>
          <input type="hidden" name="kind" value={kind} />
          <button className="text-sm text-slate-500 underline hover:text-slate-800">Forget this invite</button>
        </form>
      </div>
    </AuthShell>
  );
}
