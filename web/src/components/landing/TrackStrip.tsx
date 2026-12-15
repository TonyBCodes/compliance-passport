/**
 * TrackStrip.tsx — an endlessly scrolling strip of things we track.
 * It shows breadth at a glance. The list is drawn twice so the loop has no gap.
 */
import { CheckCircle2 } from 'lucide-react';

/** TrackStrip — takes the list of items, returns the strip. */
export function TrackStrip({ items }: { items: string[] }) {
  const loop = [...items, ...items];
  return (
    <section aria-label="What we track" className="border-y border-slate-900/5 bg-slate-50/70 py-6">
      <p className="mb-4 text-center text-xs font-medium uppercase tracking-[0.2em] text-slate-400">Tracks everything licensing asks for</p>
      <div className="marquee overflow-hidden">
        <ul className="marquee-track gap-3 pr-3">
          {loop.map((t, i) => (
            <li key={i} aria-hidden={i >= items.length} className="flex shrink-0 items-center gap-2 rounded-full border border-slate-900/5 bg-white px-4 py-2 text-sm text-slate-700 shadow-sm">
              <CheckCircle2 className="size-4 text-brand-2" /> {t}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
