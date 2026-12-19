/**
 * PasswordResetForms.tsx — the two small forms of the "Forgot password" flow.
 *
 *   ForgotPasswordForm  on /forgot-password: asks for an email address.
 *   NewPasswordForm     on /reset-password: asks for the new password twice.
 *
 * Both are "client components" ('use client') only so they can show a
 * spinner and the server's reply without reloading the page. The real work
 * (talking to Supabase) happens on the server, in app/auth/actions.ts.
 * They look like AuthForm.tsx on purpose, so the pages feel like one set.
 */
'use client';

import { useActionState } from 'react';
import { Loader2 } from 'lucide-react';
import { requestPasswordReset, setNewPassword, type AuthFormState } from '@/app/auth/actions';
import { MIN_PASSWORD_LENGTH } from '@/lib/password-reset';

/** Shared input styling (same as AuthForm), so every field looks the same. */
const INPUT =
  'mt-1.5 block w-full rounded-xl border-0 bg-white px-4 py-3 text-ink shadow-sm ring-1 ring-inset ring-slate-900/10 placeholder:text-slate-400 focus:ring-2 focus:ring-brand focus:outline-none';

/** Shared button styling (same as AuthForm). */
const BUTTON =
  'flex w-full items-center justify-center gap-2 rounded-full bg-gradient-to-r from-brand to-brand-2 py-3.5 font-semibold text-white shadow-lg shadow-brand/30 transition hover:-translate-y-0.5 disabled:translate-y-0 disabled:opacity-70';

/**
 * ErrorNote — takes an error sentence (maybe none), returns a red box or
 * nothing. role="alert" makes screen readers announce it straight away.
 */
function ErrorNote({ error }: { error?: string }) {
  if (!error) return null;
  return (
    <p role="alert" className="rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-800 ring-1 ring-rose-600/20">
      {error}
    </p>
  );
}

/**
 * ForgotPasswordForm — takes nothing, returns the "email me a link" form.
 * After it is sent, the form is swapped for a green "check your email" note
 * (the same note whether or not the address has an account).
 */
export function ForgotPasswordForm() {
  const [state, formAction, pending] = useActionState<AuthFormState, FormData>(requestPasswordReset, {});

  if (state.message) {
    return (
      <div role="status" className="rounded-2xl bg-emerald-50 p-6 text-emerald-900 ring-1 ring-emerald-600/20">
        <p className="font-semibold">Check your email</p>
        <p className="mt-1 text-sm">{state.message}</p>
      </div>
    );
  }

  return (
    <form action={formAction} className="space-y-5">
      <label className="block text-sm font-medium">
        Work email
        <input name="email" type="email" required autoComplete="email" placeholder="you@company.com" className={INPUT} />
      </label>
      <ErrorNote error={state.error} />
      <button type="submit" disabled={pending} className={BUTTON}>
        {pending && <Loader2 className="size-4 animate-spin" />}
        Email me a reset link
      </button>
    </form>
  );
}

/**
 * NewPasswordForm — takes the one-time token from the email link (or null
 * when the person already has a fresh reset session), returns the
 * "choose a new password" form. On success the server sends them to /app,
 * so this form only ever shows errors.
 */
export function NewPasswordForm({ tokenHash }: { tokenHash: string | null }) {
  const [state, formAction, pending] = useActionState<AuthFormState, FormData>(setNewPassword, {});

  return (
    <form action={formAction} className="space-y-5">
      <label className="block text-sm font-medium">
        New password
        <input
          name="password"
          type="password"
          required
          minLength={MIN_PASSWORD_LENGTH}
          maxLength={72}
          // "new-password" tells password managers to offer a strong one
          // and to save it, instead of filling in the old one.
          autoComplete="new-password"
          placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
          className={INPUT}
        />
      </label>
      <label className="block text-sm font-medium">
        Type it again
        <input
          name="confirm"
          type="password"
          required
          minLength={MIN_PASSWORD_LENGTH}
          maxLength={72}
          autoComplete="new-password"
          className={INPUT}
        />
      </label>
      {/* The one-time token rides along hidden; the server checks it. */}
      {tokenHash && <input type="hidden" name="token_hash" value={tokenHash} />}
      <ErrorNote error={state.error} />
      <button type="submit" disabled={pending} className={BUTTON}>
        {pending && <Loader2 className="size-4 animate-spin" />}
        Save new password
      </button>
    </form>
  );
}
