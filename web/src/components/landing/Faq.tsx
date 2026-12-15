/**
 * Faq.tsx — common questions, using the browser's built-in open/close
 * (<details>), so it works without any JavaScript.
 */
import { Plus } from 'lucide-react';
import { SectionHeading } from './SectionHeading';

/** Faq — takes the question/answer pairs, returns the section. */
export function Faq({ faqs }: { faqs: { q: string; a: string }[] }) {
  return (
    <section id="faq" className="scroll-mt-20 bg-slate-50 py-24 sm:py-32">
      <div className="mx-auto max-w-3xl px-5">
        <SectionHeading kicker="FAQ" title="Questions, answered" />
        <div className="mt-12 space-y-3">
          {faqs.map((f) => (
            <details key={f.q} className="group rounded-2xl border border-slate-900/5 bg-white p-5 shadow-sm open:shadow-md">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 font-medium">
                {f.q}
                <Plus className="size-5 shrink-0 text-slate-400 transition group-open:rotate-45" />
              </summary>
              <p className="mt-3 text-sm leading-relaxed text-slate-600">{f.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
