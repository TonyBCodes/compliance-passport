/**
 * links.ts — signed, expiring links for reminder messages.
 *
 * WHY THIS FILE EXISTS
 *   Security baseline, "Messaging": signed, expiring links in reminders,
 *   and never ask for credentials in a text or email. A reminder links to
 *   the right page in the app ("upload the renewal for this requirement").
 *   The link carries only ids (company, subject, requirement), never names
 *   or dates, and a signature so nobody can edit it to point elsewhere.
 *
 * WHAT A LINK DOES NOT DO
 *   It does not sign anyone in. The app still asks the person to sign in
 *   (with MFA where set up) and checks they belong to the company before
 *   showing anything. So a forwarded or leaked link reveals nothing.
 *
 * HOW
 *   token = base64url(payload JSON) + "." + base64url(HMAC-SHA256 signature)
 *   The secret key comes from the environment (REMINDER_LINK_SECRET), never
 *   from code (house rule 6).
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

/** What a reminder link points at. Ids only. */
export interface LinkTarget {
  company_id: string;
  subject_id: string;
  requirement_id: string;
}

interface Payload {
  c: string;
  s: string;
  r: string;
  /** Expiry, in seconds since 1970 (UTC). */
  exp: number;
}

/** How long a reminder link works: 14 days, long enough to cover the next tier. */
export const DEFAULT_LINK_LIFETIME_DAYS = 14;

function sign(data: string, secret: string): string {
  return createHmac('sha256', secret).update(data).digest('base64url');
}

/**
 * signLink — makes a token for a reminder link.
 * Takes: the target, the secret, the current moment and a lifetime in days.
 * Returns: the token text to put in the URL.
 * Throws: if the secret is too short to be safe.
 */
export function signLink(target: LinkTarget, secret: string, now: Date, lifetimeDays = DEFAULT_LINK_LIFETIME_DAYS): string {
  if (secret.length < 32) throw new Error('REMINDER_LINK_SECRET must be at least 32 characters.');
  const payload: Payload = {
    c: target.company_id,
    s: target.subject_id,
    r: target.requirement_id,
    exp: Math.floor(now.getTime() / 1000) + lifetimeDays * 24 * 60 * 60,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${sign(body, secret)}`;
}

/**
 * verifyLink — checks a token from a URL.
 * Takes: the token, the secret and the current moment.
 * Returns: the target if the signature is right and it has not expired;
 * otherwise null (the app then just shows its normal home page).
 */
export function verifyLink(token: string, secret: string, now: Date): LinkTarget | null {
  const [body, signature] = token.split('.');
  if (!body || !signature) return null;
  const expected = Buffer.from(sign(body, secret));
  const given = Buffer.from(signature);
  // timingSafeEqual stops an attacker from guessing the signature byte by
  // byte by timing how long the comparison takes.
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Payload;
    if (typeof p.exp !== 'number' || p.exp * 1000 < now.getTime()) return null;
    return { company_id: p.c, subject_id: p.s, requirement_id: p.r };
  } catch {
    return null;
  }
}
