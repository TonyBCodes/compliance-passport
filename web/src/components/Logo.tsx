/**
 * Logo.tsx — the brand mark (a small passport-like badge) plus the name.
 *
 * The name comes from the brand config, so this never needs editing when
 * the product is renamed. The badge is drawn in code (SVG), so there is no
 * image file to replace yet.
 */
import Link from 'next/link';
import { getBrand } from '@/config/brand';

/**
 * Logo — takes an optional `light` flag (white text, for dark backgrounds).
 * Returns a link to the home page.
 */
export function Logo({ light = false }: { light?: boolean }) {
  const brand = getBrand();
  return (
    <Link href="/" className="flex items-center gap-2.5" aria-label={`${brand.name} home`}>
      <span className="grid size-8 place-items-center rounded-xl bg-gradient-to-br from-brand via-brand-2 to-warm shadow-lg shadow-brand/30">
        {/* A simple check mark inside a rounded badge */}
        <svg viewBox="0 0 24 24" className="size-4.5 text-white" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        </svg>
      </span>
      <span className={`text-lg font-semibold tracking-tight ${light ? 'text-white' : 'text-ink'}`}>{brand.name}</span>
    </Link>
  );
}
