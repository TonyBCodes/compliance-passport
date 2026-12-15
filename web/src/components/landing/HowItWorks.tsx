/**
 * HowItWorks.tsx — the four steps from upload to audit packet.
 * Numbered cards joined by a faint line, so the flow reads left to right.
 */
import type { Step } from '@/config/brand';
import { SectionHeading } from './SectionHeading';

/** HowItWorks — takes the steps, returns the section. */
export function HowItWorks({ steps }: { steps: Step[] }) {
  return (
    <section id="how" className="mx-auto max-w-6xl scroll-mt-20 px-5 py-24 sm:py-32">
      <SectionHeading kicker="How it works" title="From a photo to audit-ready in four steps" intro="No spreadsheets, no sticky notes, no surprise visits." />
      <ol className="relative mt-16 grid gap-6 md:grid-cols-4">
        {/* The connecting line behind the cards (only on wide screens) */}
        <div className="absolute left-0 right-0 top-8 hidden h-px bg-gradient-to-r from-transparent via-slate-300 to-transparent md:block" aria-hidden />
        {steps.map((s, i) => (
          <li key={s.title} className="relative rounded-3xl border border-slate-900/5 bg-white p-6 shadow-sm transition hover:-translate-y-1 hover:shadow-xl">
            <span className="grid size-10 place-items-center rounded-2xl bg-gradient-to-br from-brand to-brand-2 font-mono text-sm font-semibold text-white shadow-lg shadow-brand/25">
              {String(i + 1).padStart(2, '0')}
            </span>
            <h3 className="mt-5 text-lg font-semibold">{s.title}</h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">{s.body}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
