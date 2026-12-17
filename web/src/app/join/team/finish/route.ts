/**
 * route.ts (/join/team/finish) — accepts a team invite for the signed-in
 * person, using the code saved by /join/team.
 *
 * The database function accept_company_invite does the real checks (code
 * known, not used, not expired, and the login's confirmed email is the
 * invited address) and adds them to the company as admin or viewer.
 *
 * WHERE THEY END UP
 *   joined           -> /app?joined=1, inside the company they joined
 *   wrong email      -> /join/confirm?kind=team&wrong=1, which offers
 *                       "Log out and use another account"; the code
 *                       cookie is KEPT, because the invite is still good
 *                       for the right login
 *   anything else    -> /app?team_invite=invalid; the cookie is removed
 */
import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { ACTIVE_COMPANY_COOKIE } from '@/lib/data/workspace';
import { looksLikeInviteCode, TEAM_INVITE_COOKIE } from '@/lib/invite';

/** GET — takes the request, returns a redirect to the dashboard (with a note). */
export async function GET(request: NextRequest) {
  const url = request.nextUrl.clone();
  url.search = '';
  const code = request.cookies.get(TEAM_INVITE_COOKIE)?.value;

  const supabase = await createClient();
  const { data } = supabase ? await supabase.auth.getClaims() : { data: null };
  if (!supabase || !data?.claims) {
    url.pathname = '/login';
    url.search = '?next=/join/team/finish';
    return NextResponse.redirect(url);
  }

  let companyId: string | null = null;
  let wrongEmail = false;
  if (looksLikeInviteCode(code)) {
    const { data: joined, error } = await supabase.rpc('accept_company_invite', { invite_code: code });
    if (!error && typeof joined === 'string') companyId = joined;
    wrongEmail = !!error && /wrong_email/.test(error.message);
  }

  url.pathname = wrongEmail ? '/join/confirm' : '/app';
  url.search = companyId ? '?joined=1' : wrongEmail ? '?kind=team&wrong=1' : '?team_invite=invalid';
  const response = NextResponse.redirect(url);
  if (companyId) {
    // Open the dashboard on the company they just joined.
    response.cookies.set(ACTIVE_COMPANY_COOKIE, companyId, { httpOnly: true, sameSite: 'lax', secure: true, path: '/' });
  }
  if (!wrongEmail) {
    // Used up (or useless): forget it.
    response.cookies.set(TEAM_INVITE_COOKIE, '', { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 0 });
  }
  return response;
}
