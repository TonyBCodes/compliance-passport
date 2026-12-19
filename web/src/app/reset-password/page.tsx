/**
 * page.tsx (/reset-password) — where the link in a password-reset email
 * lands, and where the person chooses their new password.
 *
 * It can be reached two ways:
 *   1. Our own email template (supabase/templates/reset-password.html):
 *      /reset-password?token_hash=...&type=recovery
 *      The one-time token is NOT used when the page opens. It is used only
 *      when the person presses "Save new password". Why: many work email
 *      systems (Outlook "Safe Links", virus scanners) open every link in an
 *      email automatically to check it. If opening the page used up the
 *      token, the scanner would spend it and the real person would see
 *      "link expired".
 *   2. Supabase's default email: its link signs the person in through
 *      /auth/callback, which forwards them here with a "recovery" session.
 *
 * Anyone else (no token, no fresh recovery session) is told the link is
 * missing or expired and offered a new one.
 */
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AuthShell } from '@/components/auth/AuthShell';
import { NewPasswordForm } from '@/components/auth/PasswordResetForms';
import { createClient } from '@/lib/supabase/server';
import { hasFreshRecovery, looksLikeTokenHash } from '@/lib/password-reset';

// "noindex": this page should never appear in search results.
export const metadata: Metadata = { title: 'Choose a new password', robots: { index: false } };

/**
 * ResetPasswordPage — reads token_hash and type from the address bar,
 * returns the "choose a new password" page, or redirects to
 * /forgot-password?error=link when there is nothing to reset with.
 */
export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token_hash?: string; type?: string }>;
}) {
  const { token_hash: rawToken, type } = await searchParams;
  // Only a recovery token is accepted here; other link types (sign-up
  // confirmation, invites) have their own pages.
  const tokenHash = type === 'recovery' && looksLikeTokenHash(rawToken) ? rawToken : null;

  if (!tokenHash) {
    // No token: allow only a session that a reset link started minutes ago.
    const supabase = await createClient();
    const { data } = supabase ? await supabase.auth.getClaims() : { data: null };
    if (!hasFreshRecovery(data?.claims, Math.floor(Date.now() / 1000))) {
      redirect('/forgot-password?error=link');
    }
  }

  return (
    <AuthShell
      title="Choose a new password"
      subtitle="Pick something at least 10 characters long that you don't use anywhere else. A short sentence works well."
    >
      <NewPasswordForm tokenHash={tokenHash} />
      <p className="mt-6 text-sm text-slate-500">
        Saving it signs you out on every other device, in case someone else knew the old one.
      </p>
    </AuthShell>
  );
}
