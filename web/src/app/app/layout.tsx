/**
 * layout.tsx (/app/...) — the frame around every dashboard page: the menu
 * on the left (on top on phones), the company name, and "Log out".
 *
 * What the menu shows depends on who is signed in:
 *   - company members see Overview, the brand's sections (Homes, Staff),
 *     Review (uploads waiting for a person) and Settings;
 *   - a worker linked to their own record sees "My documents";
 *   - someone with neither sees just the setup page.
 */
import type { Metadata } from 'next';
import { ClipboardCheck, FileText, Home, LayoutDashboard, Settings, Users } from 'lucide-react';
import { Logo } from '@/components/Logo';
import { NavLink } from '@/components/app/NavLink';
import { getBrand } from '@/config/brand';
import { getActiveMembership, getSession } from '@/lib/data/workspace';
import { signOut } from '@/app/auth/actions';

export const metadata: Metadata = { title: 'Dashboard' };

// Always render on request: every page depends on who is signed in.
export const dynamic = 'force-dynamic';

/** Icons for the brand's sections, by position (places first, then people). */
const SECTION_ICONS = [Home, Users];

/** AppLayout — takes the page, returns it inside the dashboard frame. */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  const membership = await getActiveMembership(session);
  const brand = getBrand();

  // How many uploads are waiting for review (members only; RLS limits it).
  let pendingReviews = 0;
  if (membership) {
    const { count } = await session.supabase
      .from('documents')
      .select('id', { count: 'exact', head: true })
      .eq('company_id', membership.company_id)
      .eq('status', 'awaiting_review');
    pendingReviews = count ?? 0;
  }

  return (
    <div className="min-h-dvh bg-slate-50 lg:flex">
      <aside className="border-b border-slate-900/5 bg-white lg:sticky lg:top-0 lg:flex lg:h-dvh lg:w-64 lg:flex-col lg:border-r lg:border-b-0">
        <div className="flex h-16 items-center justify-between px-5">
          <Logo />
        </div>
        {membership ? (
          <div className="px-5 pb-3">
            <p className="truncate text-sm font-semibold text-slate-800">{membership.company_name}</p>
            <p className="text-xs capitalize text-slate-500">{membership.role}</p>
          </div>
        ) : null}
        <nav className="flex gap-1 overflow-x-auto px-3 pb-3 lg:flex-1 lg:flex-col lg:overflow-visible">
          {membership ? (
            <>
              <NavLink href="/app" exact>
                <LayoutDashboard className="size-4" /> Overview
              </NavLink>
              {brand.app.sections.map((s, i) => {
                const Icon = SECTION_ICONS[i] ?? Users;
                return (
                  <NavLink key={s.path} href={`/app/${s.path}`}>
                    <Icon className="size-4" /> {s.label}
                  </NavLink>
                );
              })}
              <NavLink href="/app/review" count={pendingReviews}>
                <ClipboardCheck className="size-4" /> Review
              </NavLink>
              <NavLink href="/app/settings">
                <Settings className="size-4" /> Settings
              </NavLink>
            </>
          ) : null}
          {session.selfLinks.length > 0 ? (
            <NavLink href="/app/me">
              <FileText className="size-4" /> My documents
            </NavLink>
          ) : null}
        </nav>
        <div className="hidden border-t border-slate-900/5 px-5 py-4 lg:block">
          <p className="truncate text-xs text-slate-500">{session.email}</p>
          <form action={signOut} className="mt-2">
            <button className="text-sm font-medium text-slate-600 hover:text-slate-900">Log out</button>
          </form>
        </div>
      </aside>
      <main className="mx-auto w-full max-w-6xl px-5 py-8 lg:px-10 lg:py-10">
        {children}
        <form action={signOut} className="mt-12 lg:hidden">
          <button className="text-sm font-medium text-slate-600 hover:text-slate-900">Log out ({session.email})</button>
        </form>
      </main>
    </div>
  );
}
