/**
 * Hero.tsx — the first screen a visitor sees.
 *
 * Left: who it is for, the big promise, and the two buttons.
 * Right: a floating "passport" card that previews the real app, so a
 * visitor understands the product in one glance without reading.
 */
import Link from 'next/link';
import { ArrowRight, ShieldCheck, FileText, BellRing } from 'lucide-react';
import type { Brand } from '@/config/brand';
import { StatusPill } from './StatusPill';

/**
 * Headline — takes the headline text, returns it with *starred* words in
 * gradient color. Splitting on "*" gives plain, starred, plain, ... pieces.
 */
function Headline({ text }: { text: string }) {
  const parts = text.split('*');
  return (
    <h1 className="text-5xl font-semibold leading-[1.05] tracking-tight text-balance sm:text-6xl lg:text-7xl">
      {parts.map((p, i) => (i % 2 === 1 ? <span key={i} className="text-gradient">{p}</span> : p))}
    </h1>
  );
}

/** Hero — takes the brand, returns the hero section. */
export function Hero({ brand }: { brand: Brand }) {
  return (
    <section className="relative isolate overflow-hidden">
      {/* Background effects (see globals.css) */}
      <div className="aurora -z-10" aria-hidden><span /></div>
      <div className="grid-bg absolute inset-0 -z-10" aria-hidden />

      <div className="mx-auto grid max-w-6xl items-center gap-14 px-5 pb-24 pt-16 sm:pt-24 lg:grid-cols-[1.1fr_1fr]">
        <div>
          <p className="mb-6 inline-flex items-center gap-2 rounded-full border border-slate-900/10 bg-white/70 px-3.5 py-1.5 text-sm text-slate-700 shadow-sm backdrop-blur">
            <span className="relative flex size-2">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-brand-2 opacity-60" />
              <span className="relative inline-flex size-2 rounded-full bg-brand-2" />
            </span>
            {brand.eyebrow}
          </p>
          <Headline text={brand.headline} />
          <p className="mt-6 max-w-xl text-lg leading-relaxed text-slate-600 text-pretty">{brand.subhead}</p>

          <div className="mt-9 flex flex-wrap items-center gap-3">
            <Link
              href="/signup"
              className="group inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-brand to-brand-2 px-6 py-3.5 text-base font-semibold text-white shadow-xl shadow-brand/30 transition hover:-translate-y-0.5 hover:shadow-2xl"
            >
              Create your account
              <ArrowRight className="size-4 transition group-hover:translate-x-0.5" />
            </Link>
            <Link href="/login" className="inline-flex items-center rounded-full border border-slate-900/10 bg-white/80 px-6 py-3.5 text-base font-medium text-ink backdrop-blur transition hover:bg-white">
              I already have an account
            </Link>
          </div>
          <p className="mt-4 text-sm text-slate-500">{brand.ctaNote}</p>
        </div>

        {/* The floating preview card */}
        <div className="relative">
          <div className="float relative rounded-3xl border border-white/60 bg-white/75 p-5 shadow-2xl shadow-indigo-900/10 ring-1 ring-slate-900/5 backdrop-blur-xl sm:p-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-medium uppercase tracking-widest text-slate-400">Compliance passport</p>
                <p className="mt-1 text-lg font-semibold">{brand.preview.title}</p>
                <p className="text-sm text-slate-500">{brand.preview.subtitle}</p>
              </div>
              {/* Score ring: a simple circle drawn with a conic gradient */}
              <div className="grid size-16 place-items-center rounded-full" style={{ background: 'conic-gradient(var(--color-brand-2) 0 92%, #e2e8f0 92% 100%)' }}>
                <div className="grid size-12 place-items-center rounded-full bg-white text-sm font-semibold">92%</div>
              </div>
            </div>
            <ul className="mt-5 divide-y divide-slate-900/5">
              {brand.preview.items.map((item) => (
                <li key={item.label} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{item.label}</p>
                    <p className="text-xs text-slate-500">{item.person} · {item.note}</p>
                  </div>
                  <StatusPill status={item.status} />
                </li>
              ))}
            </ul>
            <button type="button" tabIndex={-1} className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-ink py-2.5 text-sm font-medium text-white">
              <FileText className="size-4" /> Export audit packet
            </button>
          </div>

          {/* Two small "toast" chips that hint at reminders and verification */}
          <div className="absolute -top-9 left-8 hidden items-center gap-2 rounded-2xl border border-white/70 bg-white/90 px-3.5 py-2.5 text-sm shadow-xl backdrop-blur sm:flex">
            <BellRing className="size-4 text-warm" /> Reminder sent to {brand.preview.items[1]?.person ?? "staff"}
          </div>
          <div className="absolute -bottom-5 -right-3 hidden items-center gap-2 rounded-2xl border border-white/70 bg-white/90 px-3.5 py-2.5 text-sm shadow-xl backdrop-blur sm:flex">
            <ShieldCheck className="size-4 text-brand-2" /> Dates confirmed by a reviewer
          </div>
        </div>
      </div>
    </section>
  );
}
