/**
 * NavLink.tsx — one link in the dashboard menu, highlighted when it is the
 * page being shown. "use client" because it reads the current address in
 * the browser.
 */
'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

/**
 * NavLink — takes the link address, whether only an exact match counts
 * (for /app itself), an optional count bubble, and the label.
 */
export function NavLink({ href, exact = false, count, children }: { href: string; exact?: boolean; count?: number; children: React.ReactNode }) {
  const path = usePathname();
  const active = exact ? path === href : path === href || path.startsWith(`${href}/`);
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={`flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-sm font-medium ${
        active ? 'bg-brand/10 text-brand' : 'text-slate-600 hover:bg-slate-900/5 hover:text-slate-900'
      }`}
    >
      <span className="flex items-center gap-2.5">{children}</span>
      {count ? <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">{count}</span> : null}
    </Link>
  );
}
