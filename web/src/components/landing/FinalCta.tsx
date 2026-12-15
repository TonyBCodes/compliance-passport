/**
 * FinalCta.tsx — the last big "sign up" band, plus the footer.
 * Visitors who read to the bottom are the most interested, so we give them
 * one clear next step.
 */
import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import type { Brand } from '@/config/brand';
import { Logo } from '@/components/Logo';

/** FinalCta — takes the brand, returns the closing band and footer. */
export function FinalCta({ brand }: { brand: Brand }) {
  const year = new Date().getFullYear();
  return (
    <>
      <section className="px-5 py-24">
        <div className="relative mx-auto max-w-5xl overflow-hidden rounded-[2rem] bg-gradient-to-br from-brand via-indigo-600 to-brand-2 px-8 py-16 text-center text-white shadow-2xl shadow-brand/30 sm:px-16">
          <div className="grid-bg absolute inset-0 opacity-40" aria-hidden />
          <h2 className="relative text-3xl font-semibold tracking-tight text-balance sm:text-5xl">Your next inspection, already handled.</h2>
          <p className="relative mx-auto mt-4 max-w-xl text-lg text-indigo-100">Join the first {brand.audience} on {brand.name}.</p>
          <div className="relative mt-8 flex flex-wrap justify-center gap-3">
            <Link href="/signup" className="group inline-flex items-center gap-2 rounded-full bg-white px-6 py-3.5 font-semibold text-ink shadow-xl transition hover:-translate-y-0.5">
              Create your account <ArrowRight className="size-4 transition group-hover:translate-x-0.5" />
            </Link>
            <Link href="/login" className="rounded-full border border-white/30 px-6 py-3.5 font-medium text-white transition hover:bg-white/10">
              Log in
            </Link>
          </div>
          {brand.comingNext.length > 0 && (
            <p className="relative mt-8 text-sm text-indigo-100/90">Coming next: {brand.comingNext.join(' · ')}</p>
          )}
        </div>
      </section>

      <footer className="border-t border-slate-900/5">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 px-5 py-10 text-sm text-slate-500 sm:flex-row">
          <Logo />
          <p>{brand.tagline}</p>
          <p>© {year} {brand.name}</p>
        </div>
      </footer>
    </>
  );
}
