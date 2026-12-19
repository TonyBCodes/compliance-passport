/**
 * AuthForm.tsx — the email/password form used on both /signup and /login.
 *
 * It is a "client component" ('use client') because it reacts as you type
 * and shows a spinner while waiting. The actual sign-up or log-in happens
 * on the server, in app/auth/actions.ts; this form only collects fields.
 */
'use client';

import { useActionState } from 'react';
import Link from 'next/link';
import { Loader2 } from 'lucide-react';
import type { AuthFormState } from '@/app/auth/actions';

type Props = {
  /** Which server action to call: signUp or signIn. */
  action: (prev: AuthFormState, data: FormData) => Promise<AuthFormState>;
  /** "signup" adds the company field and the stronger password hint. */
  mode: 'signup' | 'login';
  /** Where to go after logging in (login only). */
  next?: string;
  /** An error to show before anything is submitted (e.g. a bad email link). */
  initialError?: string;
  /** True when a worker arrived from an invite link: no company field. */
  invited?: boolean;
};

/** Shared input styling, so every field looks the same. */
const INPUT =
  'mt-1.5 block w-full rounded-xl border-0 bg-white px-4 py-3 text-ink shadow-sm ring-1 ring-inset ring-slate-900/10 placeholder:text-slate-400 focus:ring-2 focus:ring-brand focus:outline-none';

/**
 * AuthForm — takes the props above, returns the form.
 * useActionState keeps the last result from the server (error or message)
 * and tells us when a submission is still running (`pending`).
 */
export function AuthForm({ action, mode, next, initialError, invited = false }: Props) {
  const [state, formAction, pending] = useActionState(action, { error: initialError });
  const isSignup = mode === 'signup';

  // After a successful sign-up, swap the form for a "check your email" note.
  if (state.message) {
    return (
      <div role="status" className="rounded-2xl bg-emerald-50 p-6 text-emerald-900 ring-1 ring-emerald-600/20">
        <p className="font-semibold">Almost there</p>
        <p className="mt-1 text-sm">{state.message}</p>
      </div>
    );
  }

  return (
    <form action={formAction} className="space-y-5">
      {isSignup && !invited && (
        <label className="block text-sm font-medium">
          Company or home name
          <input name="company" type="text" autoComplete="organization" placeholder="Maple Street Homes LLC" className={INPUT} />
        </label>
      )}
      <label className="block text-sm font-medium">
        Work email
        <input name="email" type="email" required autoComplete="email" placeholder="you@company.com" className={INPUT} />
      </label>
      {/* The password box. On the log-in page a "Forgot password?" link sits
          on the same line as the label, where people look when they get
          stuck. The link is kept OUTSIDE the <label> so screen readers read
          the box's name as just "Password". */}
      <div>
        <div className="flex items-baseline justify-between">
          <label htmlFor="auth-password" className="text-sm font-medium">
            Password
          </label>
          {!isSignup && (
            <Link href="/forgot-password" className="text-sm font-medium text-brand hover:underline">
              Forgot password?
            </Link>
          )}
        </div>
        <input
          id="auth-password"
          name="password"
          type="password"
          required
          minLength={isSignup ? 10 : undefined}
          autoComplete={isSignup ? 'new-password' : 'current-password'}
          placeholder={isSignup ? 'At least 10 characters' : '••••••••••'}
          className={INPUT}
        />
      </div>
      {next && <input type="hidden" name="next" value={next} />}

      {state.error && (
        <p role="alert" className="rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-800 ring-1 ring-rose-600/20">
          {state.error}
        </p>
      )}

      <button
        type="submit"
        disabled={pending}
        className="flex w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-brand to-brand-2 py-3.5 font-semibold text-white shadow-lg shadow-brand/30 transition hover:-translate-y-0.5 disabled:translate-y-0 disabled:opacity-70"
      >
        {pending && <Loader2 className="size-4 animate-spin" />}
        {isSignup ? 'Create account' : 'Log in'}
      </button>
    </form>
  );
}
