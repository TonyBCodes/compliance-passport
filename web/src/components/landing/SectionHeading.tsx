/**
 * SectionHeading.tsx — the small label + title + intro used at the top of
 * each section, so every section looks consistent.
 */

/** SectionHeading — takes a kicker (small label), title and optional intro. */
export function SectionHeading({ kicker, title, intro, light = false }: { kicker: string; title: string; intro?: string; light?: boolean }) {
  return (
    <div className="mx-auto max-w-2xl text-center">
      <p className={`text-sm font-semibold uppercase tracking-[0.18em] ${light ? 'text-teal-300' : 'text-brand'}`}>{kicker}</p>
      <h2 className={`mt-3 text-3xl font-semibold tracking-tight text-balance sm:text-5xl ${light ? 'text-white' : ''}`}>{title}</h2>
      {intro && <p className={`mt-4 text-lg text-pretty ${light ? 'text-slate-300' : 'text-slate-600'}`}>{intro}</p>}
    </div>
  );
}
