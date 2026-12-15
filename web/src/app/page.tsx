/**
 * page.tsx (/) — the public landing page for new and returning customers.
 *
 * This file only puts the sections in order. Each section lives in
 * src/components/landing/, and every word and price comes from
 * src/config/brand.ts, so the page works for any industry brand.
 */
import { getBrand } from '@/config/brand';
import { Nav } from '@/components/landing/Nav';
import { Hero } from '@/components/landing/Hero';
import { TrackStrip } from '@/components/landing/TrackStrip';
import { HowItWorks } from '@/components/landing/HowItWorks';
import { Features } from '@/components/landing/Features';
import { Security } from '@/components/landing/Security';
import { Pricing } from '@/components/landing/Pricing';
import { Faq } from '@/components/landing/Faq';
import { FinalCta } from '@/components/landing/FinalCta';

/** Home — takes nothing, returns the whole landing page. */
export default function Home() {
  const brand = getBrand();
  return (
    <>
      <Nav />
      <main>
        <Hero brand={brand} />
        <TrackStrip items={brand.tracks} />
        <HowItWorks steps={brand.steps} />
        <Features features={brand.features} audience={brand.audience} />
        <Security />
        <Pricing plans={brand.plans} note={brand.pricingNote} />
        <Faq faqs={brand.faqs} />
      </main>
      <FinalCta brand={brand} />
    </>
  );
}
