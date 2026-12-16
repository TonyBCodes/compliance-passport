/**
 * proxy-session.ts — keeps a visitor's sign-in fresh and guards the app pages.
 *
 * Called from src/proxy.ts, which Next.js runs before every page request.
 * It does two jobs:
 *   1. Asks Supabase to check (and if needed refresh) the sign-in token, and
 *      copies any new cookies onto the response.
 *   2. Sends visitors who are not signed in away from /app pages to /login,
 *      remembering where they were going.
 */
import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { getSupabaseEnv } from './config';

/** Paths that need a signed-in user. Everything else is public. */
const PROTECTED_PREFIXES = ['/app'];

/**
 * updateSession — takes the incoming request, returns the response to send.
 */
export async function updateSession(request: NextRequest): Promise<NextResponse> {
  let response = NextResponse.next({ request });
  const env = getSupabaseEnv();
  const isProtected = PROTECTED_PREFIXES.some((p) => request.nextUrl.pathname.startsWith(p));

  // Safety net: if Supabase ever sends a confirmation link to the home page
  // (it does this when the link's target is not on its allowed list), the
  // one-time "?code=" arrives at "/" instead of "/auth/callback". Pass it on
  // to the callback so the person still ends up signed in.
  const code = request.nextUrl.searchParams.get('code');
  if (request.nextUrl.pathname === '/' && code) {
    const url = request.nextUrl.clone();
    url.pathname = '/auth/callback';
    url.search = `?code=${encodeURIComponent(code)}`;
    return NextResponse.redirect(url);
  }

  // No Supabase yet: public pages work, protected pages go to /login,
  // which explains that sign-in is not connected.
  if (!env) {
    return isProtected ? redirectToLogin(request) : response;
  }

  const supabase = createServerClient(env.url, env.key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        // Put refreshed cookies on the request (for this render) and on the
        // response (so the browser keeps them).
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });

  // getClaims() verifies the sign-in token. Supabase's docs say to use this
  // (not getSession) on the server, because getSession trusts the cookie
  // without checking it.
  const { data } = await supabase.auth.getClaims();
  const signedIn = Boolean(data?.claims);

  if (isProtected && !signedIn) return redirectToLogin(request);
  return response;
}

/**
 * redirectToLogin — takes the request, returns a redirect to /login with
 * ?next=<where they were going> so login can send them back afterwards.
 */
function redirectToLogin(request: NextRequest): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = '/login';
  url.search = `?next=${encodeURIComponent(request.nextUrl.pathname)}`;
  return NextResponse.redirect(url);
}
