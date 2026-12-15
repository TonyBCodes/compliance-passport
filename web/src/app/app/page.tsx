/**
 * page.tsx (/app) — the signed-in home, where the real work will happen.
 *
 * proxy.ts already sends signed-out visitors to /login, but we check again
 * here, because a page should never rely on one guard alone.
 * The dashboard itself (homes, staff, uploads, reminders) comes in a later
 * change; for now this page confirms sign-in works end to end.
 */
import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import { UploadCloud, Users, FolderCheck } from 'lucide-react';
import { Logo } from '@/components/Logo';
import { createClient } from '@/lib/supabase/server';
import { signOut } from '@/app/auth/actions';

export const metadata: Metadata = { title: 'Dashboard' };

// Always render on request: this page depends on who is signed in.
export const dynamic = 'force-dynamic';

/** AppHome — takes nothing, returns the dashboard placeholder for the signed-in user. */
export default async function AppHome() {
  const supabase = await createClient();
  if (!supabase) redirect('/login');

  // getClaims() checks the sign-in token is genuine before we trust it.
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (!claims) redirect('/login?next=/app');

  const email = typeof claims.email === 'string' ? claims.email : 'there';

  const NEXT_UP = [
    { icon: Users, title: 'Add your homes and staff', body: 'Start with one home and a few staff members.' },
    { icon: UploadCloud, title: 'Upload certificates', body: 'Photos or PDFs. We read the dates for you.' },
    { icon: FolderCheck, title: 'See your passport', body: 'Know exactly who is good, close, or overdue.' },
  ];

  return (
    <div className="min-h-dvh bg-slate-50">
      <header className="border-b border-slate-900/5 bg-white">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5">
          <Logo />
          <form action={signOut}>
            <button className="rounded-full px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-900/5">Log out</button>
          </form>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-5 py-12">
        <h1 className="text-3xl font-semibold tracking-tight">Welcome, {email}</h1>
        <p className="mt-2 text-slate-600">Your dashboard is being built. Here is what you will do first.</p>
        <div className="mt-10 grid gap-5 md:grid-cols-3">
          {NEXT_UP.map(({ icon: Icon, title, body }) => (
            <div key={title} className="rounded-3xl border border-slate-900/5 bg-white p-6 shadow-sm">
              <Icon className="size-6 text-brand" />
              <h2 className="mt-4 font-semibold">{title}</h2>
              <p className="mt-1 text-sm text-slate-600">{body}</p>
            </div>
          ))}
        </div>
      </main>
    </div>
  );
}
