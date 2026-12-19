/**
 * actions.ts — the sign-up, log-in, log-out and password-reset steps, run
 * on the server.
 *
 * These are "server actions": the forms on /signup and /login send their
 * fields straight to these functions. Passwords go from the browser to our
 * server to Supabase over HTTPS and are never stored or logged by us
 * (house rule 6). Supabase keeps only a secure hash of the password.
 */
'use server';

import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { createClient } from '@/lib/supabase/server';
import { safeNext } from '@/lib/safe-next';
import { checkNewPassword, hasFreshRecovery, looksLikeTokenHash } from '@/lib/password-reset';

/** What a form shows after it is submitted: an error, or a success note. */
export type AuthFormState = { error?: string; message?: string };

/** Shared message for when Supabase settings are missing. */
const NOT_CONNECTED = 'Sign-in is not connected yet. Please check back soon.';

/**
 * siteUrl — takes nothing, returns the site's own address (e.g. https://example.com).
 * Prefers NEXT_PUBLIC_SITE_URL; otherwise works it out from the request.
 * Used to build the link inside the confirmation email.
 */
async function siteUrl(): Promise<string> {
  if (process.env.NEXT_PUBLIC_SITE_URL) return process.env.NEXT_PUBLIC_SITE_URL.replace(/\/$/, '');
  // In production the address must come from the setting above, never from
  // the request's headers, so a forged Host header cannot change the link
  // in a confirmation email (Supabase's own redirect allow-list is a second lock).
  if (process.env.VERCEL_ENV === 'production') throw new Error('NEXT_PUBLIC_SITE_URL is not set');
  const h = await headers();
  const host = h.get('x-forwarded-host') ?? h.get('host') ?? 'localhost:3000';
  const proto = h.get('x-forwarded-proto') ?? (host.startsWith('localhost') ? 'http' : 'https');
  return `${proto}://${host}`;
}

/**
 * signUp — creates a new account.
 * Takes the previous form state (unused, required by React) and the form data
 * (email, password, company). Returns a state with an error or a "check your
 * email" message. Supabase emails a confirmation link; the account works once
 * the link is clicked.
 */
export async function signUp(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const email = String(formData.get('email') ?? '').trim();
  const password = String(formData.get('password') ?? '');
  const company = String(formData.get('company') ?? '').trim().slice(0, 120);

  // Simple checks first, so people get quick, clear feedback.
  if (!email || !email.includes('@')) return { error: 'Please enter a valid email address.' };
  if (password.length < 10) return { error: 'Please use a password of at least 10 characters.' };

  const supabase = await createClient();
  if (!supabase) return { error: NOT_CONNECTED };

  const { error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      // Where the confirmation email link sends them. Supabase only follows
      // this if it is on the project's "Redirect URLs" list, so it is kept
      // simple (no "?next=..."); the callback sends people to /app anyway.
      emailRedirectTo: `${await siteUrl()}/auth/callback`,
      // Company name only: no sensitive data here (house rule 5).
      data: { company_name: company },
    },
  });

  if (error) return { error: friendly(error.message) };
  // Same message whether or not the email was already registered, so this
  // form cannot be used to find out who has an account.
  return { message: 'Check your email for a link to confirm your account.' };
}

/**
 * signIn — logs in with email and password.
 * Takes the previous state and the form data (email, password, next).
 * On success it redirects (to "next" or /app). On failure it returns an error.
 */
export async function signIn(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const email = String(formData.get('email') ?? '').trim();
  const password = String(formData.get('password') ?? '');
  const next = safeNext(String(formData.get('next') ?? ''));

  if (!email || !password) return { error: 'Please enter your email and password.' };

  const supabase = await createClient();
  if (!supabase) return { error: NOT_CONNECTED };

  const { error } = await supabase.auth.signInWithPassword({ email, password });
  // One vague message on purpose: never say which of the two was wrong.
  if (error) return { error: 'That email and password did not match. Please try again.' };

  redirect(next);
}

/**
 * signOut — logs out and goes back to the home page.
 * Takes nothing. Never returns (it redirects).
 */
export async function signOut(): Promise<void> {
  const supabase = await createClient();
  if (supabase) await supabase.auth.signOut();
  redirect('/');
}

/**
 * requestPasswordReset — the "Forgot password?" form on /forgot-password.
 * Takes the previous state (unused) and the form data (email). Returns the
 * same "check your email" note whether or not the address has an account.
 *
 * Why the same note every time: if we said "no account with that email",
 * anyone could use this box to test which addresses are customers (called
 * "account enumeration"). Supabase only actually sends the email when the
 * account exists, and it limits how often one address can be sent a link.
 */
export async function requestPasswordReset(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const email = String(formData.get('email') ?? '').trim().slice(0, 320);
  if (!email || !email.includes('@')) return { error: 'Please enter a valid email address.' };

  const supabase = await createClient();
  if (!supabase) return { error: NOT_CONNECTED };

  // The email's link goes to /reset-password. Our own email template (see
  // supabase/templates/reset-password.html) builds that link directly with
  // a one-time token. "redirectTo" is the backup for Supabase's default
  // template: its link signs the person in through /auth/callback, which
  // then forwards them to /reset-password. Supabase only follows it if it
  // is on the project's Redirect URLs list (https://docredi.com/** is).
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: `${await siteUrl()}/auth/callback?next=/reset-password`,
  });
  // We deliberately ignore most errors (see above). We never log the email
  // address either: it is personal data and logs are kept a long time.
  if (error && error.message.toLowerCase().includes('rate limit')) {
    return { error: 'Too many reset emails were asked for just now. Please wait a few minutes and try again.' };
  }
  return {
    message:
      'If an account uses that email, a link to choose a new password is on its way. It works once and expires in one hour. Check your spam folder if it has not arrived in a few minutes.',
  };
}

/**
 * setNewPassword — the "Choose a new password" form on /reset-password.
 * Takes the previous state (unused) and the form data (password, confirm,
 * and token_hash when the person arrived from our email template's link).
 * On success it signs out every other device and redirects to /app.
 * On failure it returns an error sentence.
 *
 * Who may set a password here (anyone else gets an error):
 *   - someone holding an unused, unexpired one-time token from the email, or
 *   - someone whose current session was started by a reset link in the last
 *     ten minutes (see hasFreshRecovery). This covers Supabase's default
 *     email link, and a second try after a password Supabase refused, since
 *     the one-time token is already used up by then.
 * A normal logged-in session is NOT enough, so a borrowed or unlocked
 * computer cannot be used to change someone's password.
 */
export async function setNewPassword(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const password = String(formData.get('password') ?? '');
  const confirm = String(formData.get('confirm') ?? '');
  const tokenHash = String(formData.get('token_hash') ?? '');

  // Check simple mistakes BEFORE using the one-time token, so a typo never
  // wastes the link.
  const problem = checkNewPassword(password, confirm);
  if (problem) return { error: problem };

  const supabase = await createClient();
  if (!supabase) return { error: NOT_CONNECTED };

  // Step 1: prove the person controls the inbox.
  let allowed = false;
  if (looksLikeTokenHash(tokenHash)) {
    // Trading the token for a session uses it up; on success the person is
    // signed in with a "recovery" session for this account.
    const { error } = await supabase.auth.verifyOtp({ type: 'recovery', token_hash: tokenHash });
    allowed = !error;
  }
  if (!allowed) {
    // No token, or it was already used (e.g. this is a second try): accept
    // a recent recovery session instead. getClaims() checks the token's
    // signature, so these claims cannot be forged by editing a cookie.
    const { data } = await supabase.auth.getClaims();
    allowed = hasFreshRecovery(data?.claims, Math.floor(Date.now() / 1000));
  }
  if (!allowed) {
    return { error: 'This reset link has expired or was already used. Please ask for a new one.' };
  }

  // Step 2: set the new password. Supabase checks its own rules again here.
  const { error } = await supabase.auth.updateUser({ password });
  if (error) return { error: friendlyPassword(error.message) };

  // Step 3: sign out every OTHER device. If someone else knew the old
  // password and was logged in somewhere, this throws them out. This
  // browser stays signed in, so the person lands straight in the app.
  await supabase.auth.signOut({ scope: 'others' });

  redirect('/app');
}

/**
 * friendlyPassword — takes a raw Supabase error from changing a password,
 * returns plain English. Unknown messages get a general sentence.
 */
function friendlyPassword(raw: string): string {
  const m = raw.toLowerCase();
  if (m.includes('different from the old')) return 'Please choose a password you have not used on this account before.';
  if (m.includes('session') || m.includes('expired')) return 'This reset link has expired. Please ask for a new one.';
  if (m.includes('password')) return 'That password is too weak. Try a longer one with a mix of words.';
  if (m.includes('rate limit')) return 'Too many tries. Please wait a minute and try again.';
  return 'Something went wrong saving your new password. Please try again.';
}

/**
 * friendly — takes a raw Supabase error message, returns plain English.
 * Unknown messages get a general sentence so we never show odd internals.
 */
function friendly(raw: string): string {
  const m = raw.toLowerCase();
  if (m.includes('password')) return 'That password is too weak. Try a longer one with a mix of words.';
  if (m.includes('rate limit')) return 'Too many tries. Please wait a minute and try again.';
  return 'Something went wrong creating your account. Please try again.';
}
