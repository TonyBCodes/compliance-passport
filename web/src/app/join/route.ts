/**
 * route.ts (/join?code=...) — where a worker's invite link lands.
 *
 * Saves the code in a short-lived cookie (see lib/invite.ts), then:
 *   - signed in already  -> /join/finish links the account now;
 *   - not signed in      -> /signup, with a note to use the link's account.
 * A link with no valid-looking code goes to the home page.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { INVITE_COOKIE, INVITE_COOKIE_SECONDS, looksLikeInviteCode } from '@/lib/invite';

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
  url.pathname = data?.claims ? '/join/finish' : '/signup';
  if (!data?.claims) url.search = '?invited=1';

  const response = NextResponse.redirect(url);
  response.cookies.set(INVITE_COOKIE, code, {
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
