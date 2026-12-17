/**
 * actions.ts — the sign-up, log-in and log-out steps, run on the server.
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
 * friendly — takes a raw Supabase error message, returns plain English.
 * Unknown messages get a general sentence so we never show odd internals.
 */
function friendly(raw: string): string {
  const m = raw.toLowerCase();
  if (m.includes('password')) return 'That password is too weak. Try a longer one with a mix of words.';
  if (m.includes('rate limit')) return 'Too many tries. Please wait a minute and try again.';
  return 'Something went wrong creating your account. Please try again.';
}
