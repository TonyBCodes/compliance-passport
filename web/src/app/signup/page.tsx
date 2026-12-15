/**
 * page.tsx (/signup) — where new customers create an account.
 * The form sends its fields to the signUp server action.
 */
import Link from 'next/link';
import type { Metadata } from 'next';
import { AuthShell } from '@/components/auth/AuthShell';
import { AuthForm } from '@/components/auth/AuthForm';
import { signUp } from '@/app/auth/actions';

export const metadata: Metadata = { title: 'Create your account' };

/** SignupPage — takes nothing, returns the sign-up page. */
export default function SignupPage() {
  return (
    <AuthShell
      title="Create your account"
      subtitle={<>Already have one? <Link href="/login" className="font-medium text-brand hover:underline">Log in</Link></>}
    >
      <AuthForm action={signUp} mode="signup" />
      <p className="mt-6 text-xs text-slate-500">
        We never ask for Social Security numbers, bank details, or background-check reports.
      </p>
    </AuthShell>
  );
}
