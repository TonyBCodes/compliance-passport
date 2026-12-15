/**
 * page.tsx (/login) — where returning customers log in.
 *
 * Reads two optional values from the address bar:
 *   ?next=/app/...  where to go after logging in (checked by safeNext)
 *   ?error=link     shown when an email link was expired or already used
 */
import Link from 'next/link';
import type { Metadata } from 'next';
import { AuthShell } from '@/components/auth/AuthShell';
import { AuthForm } from '@/components/auth/AuthForm';
import { signIn } from '@/app/auth/actions';
import { safeNext } from '@/lib/safe-next';

export const metadata: Metadata = { title: 'Log in' };

/**
 * LoginPage — takes the address-bar values (a Promise in Next.js 16),
 * returns the log-in page.
 */
export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next, error } = await searchParams;
  return (
    <AuthShell
      title="Welcome back"
      subtitle={<>New here? <Link href="/signup" className="font-medium text-brand hover:underline">Create an account</Link></>}
    >
      <AuthForm
        action={signIn}
        mode="login"
        next={safeNext(next)}
        initialError={error === 'link' ? 'That email link has expired or was already used. Please log in.' : undefined}
      />
    </AuthShell>
  );
}
