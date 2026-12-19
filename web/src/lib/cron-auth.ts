/**
 * cron-auth.ts — the one check every scheduled job (web/vercel.json "crons")
 * makes before doing anything: did the caller send our CRON_SECRET?
 *
 * Vercel's scheduler sends "Authorization: Bearer <CRON_SECRET>" with every
 * scheduled run. Anyone else who finds a job's address gets "401
 * Unauthorized" and nothing happens. Shared by /api/cron/reminders and
 * /api/cron/documents so the rule is written once.
 *
 * Kept free of Next.js code, so tests/cron-auth.test.ts can run it directly.
 */
import { createHash, timingSafeEqual } from 'node:crypto';

/** The shortest CRON_SECRET we accept; anything shorter is treated as "not set". */
export const MIN_CRON_SECRET_LENGTH = 16;

/**
 * sameSecret — takes what the caller sent and what we expect, returns true
 * only if they match. Both are hashed first so the comparison has a fixed
 * length and takes the same time whether a guess is close or not (so the
 * secret cannot be guessed letter by letter by timing the answers).
 */
function sameSecret(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

/**
 * isCronCaller — takes the request's Authorization header (or null) and the
 * configured secret (or undefined); returns true only when the secret is
 * set, long enough, and the header is exactly "Bearer <secret>".
 * A missing or short secret always says no, so a forgotten setting can
 * never leave a job open to the whole internet.
 */
export function isCronCaller(authorization: string | null, cronSecret: string | undefined): boolean {
  if (!cronSecret || cronSecret.length < MIN_CRON_SECRET_LENGTH) return false;
  return sameSecret(authorization ?? '', `Bearer ${cronSecret}`);
}
