/**
 * route.ts (/join/team?code=...) — where a team invite link (owner invites
 * someone as an admin or viewer) lands.
 *
 * Works like /join (the worker invite): saves the code in a short-lived,
 * browser-only cookie, then:
 *   - signed in already  -> /join/confirm?kind=team, which shows who is
 *                           logged in and who the invite is for first;
 *   - not signed in      -> /signup?invited=team, which explains they must
 *                           use the email address the invite was sent to.
 * A link with no valid-looking code goes to the home page.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { INVITE_COOKIE_SECONDS, looksLikeInviteCode, TEAM_INVITE_COOKIE } from '@/lib/invite';

/** GET — takes the request, returns a redirect with the cookie set. */
export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get('code');
  const url = request.nextUrl.clone();
  url.search = '';
  if (!looksLikeInviteCode(code)) {
    url.pathname = '/';
    return NextResponse.redirect(url);
  }

  const supabase = await createClient();
  const { data } = supabase ? await supabase.auth.getClaims() : { data: null };
  url.pathname = data?.claims ? '/join/confirm' : '/signup';
  url.search = data?.claims ? '?kind=team' : '?invited=team';

  const response = NextResponse.redirect(url);
  response.cookies.set(TEAM_INVITE_COOKIE, code, {
    httpOnly: true, // never readable by page scripts
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: INVITE_COOKIE_SECONDS,
  });
  // Do not let the address with the code be passed to other sites.
  response.headers.set('Referrer-Policy', 'no-referrer');
  return response;
}
