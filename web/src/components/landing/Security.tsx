/**
 * Security.tsx — a dark band about privacy and safety.
 *
 * These promises come straight from house rule 5 and the project's
 * security baseline. They apply to every brand, so they live here rather
 * than in brand.ts. If the baseline changes, update this list too.
 */
import { Lock, EyeOff, Trash2, ScrollText } from 'lucide-react';
import { SectionHeading } from './SectionHeading';

const POINTS = [
  { icon: EyeOff, title: 'We hold less', body: 'No Social Security numbers, bank or card numbers, full license numbers, or background-check reports. Ever.' },
  { icon: Trash2, title: 'Originals deleted', body: 'Once a document is reviewed, we keep the dates and proof we need and delete the upload.' },
  { icon: Lock, title: 'Walled off by company', body: 'Database rules make sure one company can never see another company’s data.' },
  { icon: ScrollText, title: 'Every change logged', body: 'A permanent history shows who changed what and when, ready for any review.' },
];

/** Security — takes nothing, returns the section. */
export function Security() {
  return (
    <section id="security" className="relative scroll-mt-20 overflow-hidden bg-ink py-24 text-white sm:py-32">
      <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-teal-400/60 to-transparent" aria-hidden />
      <div className="absolute -top-40 left-1/2 size-[600px] -translate-x-1/2 rounded-full bg-brand/30 blur-[120px]" aria-hidden />
      <div className="relative mx-auto max-w-6xl px-5">
        <SectionHeading light kicker="Privacy and security" title="Built to protect the people you employ" intro="The safest data is data we never keep." />
        <div className="mt-16 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {POINTS.map(({ icon: Icon, title, body }) => (
            <div key={title} className="rounded-3xl border border-white/10 bg-white/[.04] p-6 backdrop-blur transition hover:bg-white/[.07]">
              <Icon className="size-6 text-teal-300" />
              <h3 className="mt-4 font-semibold">{title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-300">{body}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
