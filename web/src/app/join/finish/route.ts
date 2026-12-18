/**
 * route.ts (/join/finish) — links a signed-in worker's account to the
 * staff record their invite was for, using the code saved by /join.
 *
 * The database function claim_subject_invite does the real checks (code
 * known, not used, not expired, record not linked to someone else) and
 * gives one vague message for every failure.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { INVITE_COOKIE, looksLikeInviteCode } from '@/lib/invite';

/** GET — takes the request, returns a redirect to "My documents" (or an explanation). */
export async function GET(request: NextRequest) {
  const url = request.nextUrl.clone();
  url.search = '';
  const code = request.cookies.get(INVITE_COOKIE)?.value;

  const supabase = await createClient();
  const { data } = supabase ? await supabase.auth.getClaims() : { data: null };
  if (!supabase || !data?.claims) {
    url.pathname = '/login';
    url.search = '?next=/join/finish';
    return NextResponse.redirect(url);
  }

  let ok = false;
  let alreadyLinked = false;
  if (looksLikeInviteCode(code)) {
    const { error } = await supabase.rpc('claim_subject_invite', { invite_code: code });
    ok = !error;
    // This login already has its own record in that company (one login =
    // one person per company, migration 20261225000000). The invite is
    // still good for the right person, so keep it and explain.
    alreadyLinked = !!error && /already_linked/.test(error.message);
  }
  if (alreadyLinked) {
    url.pathname = '/join/confirm';
    url.search = '?kind=staff&linked=1';
    return NextResponse.redirect(url);
  }
  url.pathname = '/app/me';
  url.search = ok ? '?welcome=1' : '?invite=invalid';
  const response = NextResponse.redirect(url);
  // The code is used up (or useless): forget it either way.
  response.cookies.set(INVITE_COOKIE, '', { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 0 });
  return response;
}
