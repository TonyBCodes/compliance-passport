/**
 * page.tsx (/signup) — where new customers (and invited workers) create an account.
 * The form sends its fields to the signUp server action.
 */
import Link from 'next/link';
import type { Metadata } from 'next';
import { AuthShell } from '@/components/auth/AuthShell';
import { AuthForm } from '@/components/auth/AuthForm';
import { signUp } from '@/app/auth/actions';

export const metadata: Metadata = { title: 'Create your account' };

/**
 * SignupPage — takes the address's query (?invited=1 when a worker came
 * from an invite link, ?invited=team when an owner invited them as an
 * admin or viewer), returns the sign-up page. Invited people do not need
 * the company field: the company already exists.
 */
export default async function SignupPage({ searchParams }: { searchParams: Promise<{ invited?: string }> }) {
  const invitedAs = (await searchParams).invited;
  const team = invitedAs === 'team';
  const invited = invitedAs === '1' || team;
  return (
    <AuthShell
      title={invited ? 'You were invited' : 'Create your account'}
      subtitle={
        <>
          {team
            ? 'Create an account with the email address the invite was sent to, and you will join the team. '
            : invited
              ? 'Create an account to see and upload your own documents. '
              : null}
          Already have one? <Link href="/login" className="font-medium text-brand hover:underline">Log in</Link>
        </>
      }
    >
      <AuthForm action={signUp} mode="signup" invited={invited} />
      <p className="mt-6 text-xs text-slate-500">
        We never ask for Social Security numbers, bank details, or background-check reports.
      </p>
    </AuthShell>
  );
}
