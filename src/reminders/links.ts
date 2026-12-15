/**
 * links.ts — signed, expiring links for reminder messages.
 *
 * WHY THIS FILE EXISTS
 *   Security baseline, "Messaging": signed, expiring links in reminders,
 *   and never ask for credentials in a text or email. A reminder links to
 *   the right page in the app ("upload the renewal for this requirement").
 *   The link carries only ids (company, subject, requirement), never names
 *   or dates, and a signature so nobody can edit it to point elsewhere.
 *   The signing itself lives in src/security/tokens.ts.
 *
 * WHAT A LINK DOES NOT DO
 *   It does not sign anyone in. The app still asks the person to sign in
 *   (with MFA where set up) and checks they belong to the company before
 *   showing anything. So a forwarded or leaked link reveals nothing.
 *
 * The secret comes from the environment (REMINDER_LINK_SECRET).
 */
import { signToken, verifyToken } from '../security/tokens.js';

/** What a reminder link points at. Ids only. */
export interface LinkTarget {
  company_id: string;
  subject_id: string;
  requirement_id: string;
}

/** How long a reminder link works: 14 days, long enough to cover the next tier. */
export const DEFAULT_LINK_LIFETIME_DAYS = 14;

/**
 * signLink — makes a token for a reminder link.
 * Takes: the target, the secret, the current moment and a lifetime in days.
 * Returns: the token text to put in the URL.
 * Throws: if the secret is too short to be safe.
 */
export function signLink(target: LinkTarget, secret: string, now: Date, lifetimeDays = DEFAULT_LINK_LIFETIME_DAYS): string {
  return signToken(
    { k: 'reminder', c: target.company_id, s: target.subject_id, r: target.requirement_id },
    secret,
    now,
    lifetimeDays * 24 * 60 * 60,
  );
}

/**
 * verifyLink — checks a token from a URL.
 * Returns: the target if the signature is right, it is a reminder link,
 * and it has not expired; otherwise null (the app then just shows its
 * normal home page).
 */
export function verifyLink(token: string, secret: string, now: Date): LinkTarget | null {
  const p = verifyToken(token, secret, now);
  if (!p || p.k !== 'reminder' || !p.c || !p.s || !p.r) return null;
  return { company_id: p.c, subject_id: p.s, requirement_id: p.r };
}
