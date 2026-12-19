/**
 * next.config.ts — settings for Next.js, the framework that builds the website.
 *
 * WHAT IS IN HERE
 *   1. Security headers on every page, so browsers refuse common tricks
 *      (being shown inside another site's frame, guessing file types,
 *      leaking the full page address to other sites, loading plug-ins,
 *      sending forms to other sites, and using the camera or microphone).
 *   2. How the website reaches the rules engine, which lives one folder up
 *      (../src) next to the rule packs (../rule-packs). The dashboard runs
 *      the very same engine code the tests check, instead of a copy.
 *
 * WHY "webpack" AND NOT TURBOPACK
 *   The engine's files import each other as "./dates.js" while the file on
 *   disk is "dates.ts" (the standard way for Node.js TypeScript code).
 *   Webpack can be told to try ".ts" for a ".js" import (extensionAlias);
 *   Turbopack, Next.js's newer bundler, cannot yet. So package.json runs
 *   "next dev --webpack" and "next build --webpack".
 */
import type { NextConfig } from 'next';
import path from 'node:path';

/** This folder (web/) and the repository root one level up. */
const webRoot = import.meta.dirname;
const repoRoot = path.join(webRoot, '..');

/** The headers every page gets. */
const SECURITY_HEADERS = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // The site never needs the camera, microphone, location or payment
  // features, so the browser should refuse them even if a bug asked.
  // (Photos are picked with a normal file box, which needs none of these.)
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()' },
  // Always use HTTPS for this site AND every docredi.com sub-address, for
  // two years. Vercel already sends this header without
  // "includeSubDomains"; adding it means a sign-in cookie can never be
  // sent over plain HTTP to a sub-address someone tricks a browser into
  // visiting (security audit, Dec 18, 2026 ET). "preload" (asking browsers
  // to build this in) is left out on purpose: it is very hard to undo.
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
];

/**
 * contentSecurityPolicy — takes who may frame the page ('none' or 'self'),
 * returns a Content-Security-Policy value.
 *
 * WHY THESE PARTS, AND WHY NOT MORE (YET)
 *   object-src 'none'  no old browser plug-ins (Flash and friends)
 *   base-uri 'self'    an injected <base> tag cannot re-point our links
 *   form-action 'self' forms (log-in, uploads) can only post to our site
 *   frame-ancestors    who may show this page inside a frame
 *   A strict "script-src" (which scripts may run) is the next step, but
 *   Next.js adds small inline scripts to every page, so it needs a
 *   per-request "nonce" set up in proxy.ts. That is a bigger change, left
 *   for its own pull request so it can be tested on its own.
 */
function contentSecurityPolicy(frameAncestors: "'none'" | "'self'"): string {
  return ["object-src 'none'", "base-uri 'self'", "form-action 'self'", `frame-ancestors ${frameAncestors}`].join('; ');
}

const nextConfig: NextConfig = {
  // Do not announce "X-Powered-By: Next.js" on every answer: it only helps
  // someone looking for sites running a version with a known bug.
  poweredByHeader: false,

  // When the site is deployed, include files from the whole repository
  // (the engine and rule packs), not only web/.
  outputFileTracingRoot: repoRoot,

  // Server actions receive uploads. Vercel refuses request bodies over
  // 4.5 MB, so we stay under that; the upload form shrinks big photos in
  // the browser first (components/app/UploadForm.tsx).
  experimental: { serverActions: { bodySizeLimit: '4mb' } },

  webpack(config) {
    // "./dates.js" in the engine means "./dates.ts" on disk.
    config.resolve.extensionAlias = { '.js': ['.ts', '.tsx', '.js'] };
    // The engine's packages (zod, yaml, the Anthropic SDK) are installed in
    // web/node_modules, so look there first, even for files in ../src.
    config.resolve.modules = [path.join(webRoot, 'node_modules'), 'node_modules'];
    // A rule pack .yaml file is imported as plain text, then checked by the
    // engine's loader (src/engine/rule-pack/loader.ts) like everywhere else.
    config.module.rules.push({ test: /\.ya?ml$/, type: 'asset/source' });
    return config;
  },

  async headers() {
    return [
      // Every page except the document viewer may never be framed at all.
      {
        source: '/((?!documents/open/).*)',
        headers: [
          ...SECURITY_HEADERS,
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Content-Security-Policy', value: contentSecurityPolicy("'none'") },
        ],
      },
      // The document viewer may be framed by our own pages only (the
      // review screen shows a PDF inside the page).
      // (src/documents/access.ts also sets its own frame-ancestors on the file.)
      { source: '/documents/open/:token*', headers: [...SECURITY_HEADERS, { key: 'X-Frame-Options', value: 'SAMEORIGIN' }] },
    ];
  },
};

export default nextConfig;
