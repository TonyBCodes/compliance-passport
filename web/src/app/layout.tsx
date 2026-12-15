/**
 * layout.tsx — the frame around every page: fonts, page title, and <body>.
 *
 * The page title and description come from the brand config, so renaming
 * the product in src/config/brand.ts renames the browser tab too.
 */
import type { Metadata } from 'next';
import { GeistSans } from 'geist/font/sans';
import { GeistMono } from 'geist/font/mono';
import { getBrand } from '@/config/brand';
import './globals.css';

const brand = getBrand();

/** Title and description that search engines and link previews show. */
export const metadata: Metadata = {
  title: `${brand.name} · ${brand.tagline}`,
  description: brand.subhead,
};

/**
 * RootLayout — takes the page to show (children), returns the full HTML page.
 * Geist fonts are bundled with the site, so no outside font service is called.
 */
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body className="font-sans">{children}</body>
    </html>
  );
}
