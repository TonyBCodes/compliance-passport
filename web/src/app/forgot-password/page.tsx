/**
 * page.tsx (/forgot-password) — where someone who forgot their password asks
 * for a reset link by email.
 *
 * Reached from the "Forgot password?" link on /login. The form sends the
 * address to requestPasswordReset (app/auth/actions.ts), which asks
 * Supabase to email a one-time link to /reset-password.
 */
import Link from 'next/link';
import type { Metadata } from 'next';
import { AuthShell } from '@/components/auth/AuthShell';
import { ForgotPasswordForm } from '@/components/auth/PasswordResetForms';

// "noindex": search engines have no reason to list this page.
export const metadata: Metadata = { title: 'Forgot password', robots: { index: false } };

/**
 * ForgotPasswordPage — reads "?error=" from the address bar (a Promise in
 * Next.js 16), returns the page. "?error=link" means a reset link was
 * expired or already used, so we say so above the form.
 */
export default async function ForgotPasswordPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  return (
    <AuthShell
      title="Reset your password"
      subtitle={
        <>
          Type the email you log in with and we will send you a link to choose a new password.{' '}
          <Link href="/login" className="font-medium text-brand hover:underline">
            Back to log in
          </Link>
        </>
      }
    >
      {error === 'link' && (
        <p role="alert" className="mb-5 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-600/20">
          That reset link has expired or was already used. Ask for a new one below.
        </p>
      )}
      <ForgotPasswordForm />
    </AuthShell>
  );
}
