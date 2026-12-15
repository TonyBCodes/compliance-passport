/**
 * Nav.tsx — the bar across the top of the landing page.
 *
 * It "sticks" to the top as you scroll and turns frosted-glass so the page
 * shows through. It holds the two entry points the owner asked for:
 * "Log in" (existing customers) and "Get started" (new customers).
 */
import Link from 'next/link';
import { Logo } from '@/components/Logo';

/** Section links in the middle of the bar. Each jumps to a section id. */
const LINKS = [
  { href: '#how', label: 'How it works' },
  { href: '#features', label: 'Features' },
  { href: '#security', label: 'Security' },
  { href: '#pricing', label: 'Pricing' },
  { href: '#faq', label: 'FAQ' },
];

/** Nav — takes nothing, returns the top bar. */
export function Nav() {
  return (
    <header className="sticky top-0 z-50 border-b border-slate-900/5 bg-white/70 backdrop-blur-xl">
      <nav className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5">
        <Logo />
        <ul className="hidden items-center gap-7 text-sm text-slate-600 md:flex">
          {LINKS.map((l) => (
            <li key={l.href}>
              <a href={l.href} className="transition hover:text-ink">{l.label}</a>
            </li>
          ))}
        </ul>
        <div className="flex items-center gap-2">
          <Link href="/login" className="rounded-full px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-900/5">
            Log in
          </Link>
          <Link href="/signup" className="rounded-full bg-ink px-4 py-2 text-sm font-medium text-white shadow-lg shadow-ink/20 transition hover:-translate-y-0.5 hover:bg-slate-800">
            Get started
          </Link>
        </div>
      </nav>
    </header>
  );
}
