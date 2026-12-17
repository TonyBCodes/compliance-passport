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

// ---------------------------------------------------------------------------
// Links about the ADDRESS itself: "confirm" and "stop"
// ---------------------------------------------------------------------------

/**
 * What a confirm or stop link is about: one reminder contact (a row of
 * notification_contacts), plus a short fingerprint of its address (see
 * addresses.ts). If the company later changes that contact to another
 * address, the fingerprint no longer matches and the old link does nothing.
 */
export interface ContactLinkTarget {
  contact_id: string;
  fingerprint: string;
}

/**
 * The two kinds of address link:
 *   contact_confirm  "Yes, send me reminders" (in the confirmation email)
 *   contact_stop     "Stop these emails" (in every reminder email)
 */
export type ContactLinkKind = 'contact_confirm' | 'contact_stop';

/**
 * How long each works. A confirmation is a one-off, so 7 days. A stop link
 * must keep working for as long as someone might open an old email, so
 * 90 days (and every new reminder carries a fresh one).
 */
export const CONTACT_LINK_LIFETIME_DAYS: Record<ContactLinkKind, number> = { contact_confirm: 7, contact_stop: 90 };

/**
 * signContactLink — makes a token for a confirm or stop link.
 * Takes: the kind, the target, the secret and the current moment.
 * Returns: the token text to put in the URL.
 */
export function signContactLink(kind: ContactLinkKind, target: ContactLinkTarget, secret: string, now: Date): string {
  return signToken({ k: kind, i: target.contact_id, f: target.fingerprint }, secret, now, CONTACT_LINK_LIFETIME_DAYS[kind] * 24 * 60 * 60);
}

/**
 * verifyContactLink — checks a confirm or stop token.
 * Returns the target if the signature is right, the kind matches and it
 * has not expired; otherwise null. The caller must still check that the
 * contact exists and that its address still has this fingerprint.
 */
export function verifyContactLink(kind: ContactLinkKind, token: string, secret: string, now: Date): ContactLinkTarget | null {
  const p = verifyToken(token, secret, now);
  if (!p || p.k !== kind || !p.i || !p.f) return null;
  return { contact_id: p.i, fingerprint: p.f };
}
