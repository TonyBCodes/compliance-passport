/**
 * tokens.ts — small signed, expiring tokens, used for reminder links and
 * for short-lived "view or print this document" links.
 *
 * HOW A TOKEN LOOKS
 *   base64url(JSON payload) + "." + base64url(HMAC-SHA256 signature)
 *   The payload holds ids and an expiry ("exp", seconds since 1970 UTC).
 *   Anyone can read a payload, so it must never hold names, dates or other
 *   personal details; the signature only stops it being changed.
 *
 * Secrets come from the environment (house rule 6) and must be at least 32
 * characters.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

/** Signs the text with the secret. */
function hmac(data: string, secret: string): string {
  return createHmac('sha256', secret).update(data).digest('base64url');
}

/**
 * signToken — makes a token.
 * Takes: the payload (ids only), the secret, the current moment and how
 * many seconds the token should work. Returns: the token text.
 */
export function signToken(payload: Record<string, string>, secret: string, now: Date, lifetimeSeconds: number): string {
  if (secret.length < 32) throw new Error('Token secrets must be at least 32 characters.');
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Math.floor(now.getTime() / 1000) + lifetimeSeconds })).toString(
    'base64url',
  );
  return `${body}.${hmac(body, secret)}`;
}

/**
 * verifyToken — checks a token's signature and expiry.
 * Returns: the payload (without exp) if it is genuine and still valid;
 * otherwise null. Never throws on bad input.
 */
export function verifyToken(token: string, secret: string, now: Date): Record<string, string> | null {
  const [body, signature, extra] = token.split('.');
  if (!body || !signature || extra !== undefined) return null;
  const expected = Buffer.from(hmac(body, secret));
  const given = Buffer.from(signature);
  // timingSafeEqual stops an attacker guessing the signature byte by byte
  // by timing how long the comparison takes.
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const { exp, ...rest } = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (typeof exp !== 'number' || exp * 1000 < now.getTime()) return null;
    if (!Object.values(rest).every((v) => typeof v === 'string')) return null;
    return rest as Record<string, string>;
  } catch {
    return null;
  }
}
