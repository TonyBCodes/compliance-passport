/**
 * route.ts (/auth/callback) — where the link in a confirmation email lands.
 *
 * Supabase adds a one-time code to the link. We trade that code for a
 * signed-in session (stored in cookies), then send the person on to the app.
 * Password-reset emails (Supabase's default template) land here too, with
 * ?next=/reset-password, so the person can then choose a new password.
 * If anything is wrong, they go to /login (or, for a reset link, back to
 * /forgot-password) with a short error note.
 */
import { NextResponse, type NextRequest } from 'next/server';
import type { EmailOtpType } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import { safeNext } from '@/lib/safe-next';

/**
 * GET — takes the incoming request, returns a redirect.
 * Handles both link styles Supabase can send: "?code=" (the default for
 * server-side sign-in) and "?token_hash=&type=" (custom email templates).
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const code = searchParams.get('code');
  const tokenHash = searchParams.get('token_hash');
  const type = searchParams.get('type') as EmailOtpType | null;
  const next = safeNext(searchParams.get('next'));

  const supabase = await createClient();
  if (supabase) {
    if (code) {
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      if (!error) return NextResponse.redirect(`${origin}${next}`);
    } else if (tokenHash && type) {
      const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
      if (!error) return NextResponse.redirect(`${origin}${next}`);
    }
  }
  // A failed password-reset link goes back to the "Forgot password" page
  // (so they can ask for a fresh link); any other failed link goes to /login.
  const failPath = next === '/reset-password' ? '/forgot-password?error=link' : '/login?error=link';
  return NextResponse.redirect(`${origin}${failPath}`);
}
