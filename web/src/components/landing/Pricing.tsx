/**
 * Pricing.tsx — price cards. All prices come from brand.ts.
 * For Michigan AFC, pricing is not decided yet, so the cards say
 * "Coming soon" instead of a made-up number.
 */
import Link from 'next/link';
import { Check } from 'lucide-react';
import type { Plan } from '@/config/brand';
import { SectionHeading } from './SectionHeading';

/** Pricing — takes the plans and a note, returns the section. */
export function Pricing({ plans, note }: { plans: Plan[]; note: string }) {
  return (
    <section id="pricing" className="mx-auto max-w-6xl scroll-mt-20 px-5 py-24 sm:py-32">
      <SectionHeading kicker="Pricing" title="Simple pricing, founding perks" />
      <div className="mx-auto mt-16 grid max-w-4xl gap-6 md:grid-cols-2">
        {plans.map((p) => (
          <div
            key={p.name}
            className={`relative rounded-3xl p-8 ${p.highlight ? 'bg-gradient-to-b from-brand to-indigo-700 text-white shadow-2xl shadow-brand/30' : 'border border-slate-900/10 bg-white shadow-sm'}`}
          >
            {p.highlight && (
              <span className="absolute -top-3 left-8 rounded-full bg-warm px-3 py-1 text-xs font-semibold text-ink shadow">Limited spots</span>
            )}
            <h3 className="text-lg font-semibold">{p.name}</h3>
            <p className="mt-4 flex items-baseline gap-1">
              <span className="text-4xl font-semibold tracking-tight">{p.price}</span>
              {p.unit && <span className={p.highlight ? 'text-indigo-200' : 'text-slate-500'}>{p.unit}</span>}
            </p>
            <p className={`mt-3 text-sm ${p.highlight ? 'text-indigo-100' : 'text-slate-600'}`}>{p.blurb}</p>
            <ul className="mt-6 space-y-3 text-sm">
              {p.perks.map((perk) => (
                <li key={perk} className="flex items-center gap-2.5">
                  <Check className={`size-4 ${p.highlight ? 'text-teal-300' : 'text-brand-2'}`} /> {perk}
                </li>
              ))}
            </ul>
            <Link
              href="/signup"
              className={`mt-8 block rounded-full py-3 text-center text-sm font-semibold transition hover:-translate-y-0.5 ${p.highlight ? 'bg-white text-ink' : 'bg-ink text-white'}`}
            >
              Get started
            </Link>
          </div>
        ))}
      </div>
      <p className="mt-8 text-center text-sm text-slate-500">{note}</p>
    </section>
  );
}
