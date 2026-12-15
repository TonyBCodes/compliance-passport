/**
 * Features.tsx — a grid of feature cards (three across on wide screens).
 */
import type { Feature } from '@/config/brand';
import { ICONS } from '@/components/icons';
import { SectionHeading } from './SectionHeading';

/** Features — takes the features and audience word, returns the section. */
export function Features({ features, audience }: { features: Feature[]; audience: string }) {
  return (
    <section id="features" className="scroll-mt-20 bg-gradient-to-b from-slate-50 to-white py-24 sm:py-32">
      <div className="mx-auto max-w-6xl px-5">
        <SectionHeading kicker="Features" title="Everything in one calm place" intro={`Made for busy ${audience} who would rather run their business than chase paperwork.`} />
        <div className="mt-16 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {features.map((f) => {
            const Icon = ICONS[f.icon];
            return (
              <div
                key={f.title}
                className={`group relative overflow-hidden rounded-3xl border border-slate-900/5 bg-white p-7 shadow-sm transition hover:shadow-xl`}
              >
                {/* A soft color wash that appears on hover */}
                <div className="absolute -right-16 -top-16 size-48 rounded-full bg-gradient-to-br from-brand/10 to-brand-2/10 opacity-0 blur-2xl transition group-hover:opacity-100" aria-hidden />
                <span className="grid size-11 place-items-center rounded-2xl bg-slate-900/[.04] text-brand ring-1 ring-slate-900/5">
                  <Icon className="size-5" />
                </span>
                <h3 className="mt-5 text-lg font-semibold">{f.title}</h3>
                <p className="mt-2 max-w-md text-sm leading-relaxed text-slate-600">{f.body}</p>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
