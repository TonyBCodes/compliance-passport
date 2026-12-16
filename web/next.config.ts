/**
 * next.config.ts — settings for Next.js, the framework that builds the website.
 *
 * WHAT IS IN HERE
 *   1. Security headers on every page, so browsers refuse common tricks
 *      (being shown inside another site's frame, guessing file types, and
 *      leaking the full page address to other sites).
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
];

const nextConfig: NextConfig = {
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
      { source: '/((?!documents/open/).*)', headers: [...SECURITY_HEADERS, { key: 'X-Frame-Options', value: 'DENY' }] },
      // The document viewer may be framed by our own pages only (the
      // review screen shows a PDF inside the page).
      { source: '/documents/open/:token*', headers: [...SECURITY_HEADERS, { key: 'X-Frame-Options', value: 'SAMEORIGIN' }] },
    ];
  },
};

export default nextConfig;
