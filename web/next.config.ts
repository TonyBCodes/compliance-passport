/**
 * next.config.ts — settings for Next.js, the framework that builds the website.
 *
 * We keep this almost empty on purpose. The one setting below adds basic
 * security headers to every page so browsers refuse common tricks
 * (being shown inside another site's frame, guessing file types, and
 * leaking the full page address to other sites).
 */
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // The website lives in its own folder (web/) inside the repository.
  // This tells the build tool to treat web/ as the project's root, so it
  // does not get confused by the engine's package files one level up.
  turbopack: { root: import.meta.dirname },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
    ];
  },
};

export default nextConfig;
