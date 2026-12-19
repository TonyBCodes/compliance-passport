/**
 * password-reset.ts — small, pure checks used by the "Forgot password" flow.
 *
 * The flow (see app/forgot-password and app/reset-password):
 *   1. Someone types their email on /forgot-password. Supabase emails them a
 *      one-time reset link (if, and only if, that email has an account).
 *   2. The link opens /reset-password, where they choose a new password.
 *
 * These helpers have no network or database calls, so they can be tested
 * on their own (tests/password-reset.test.ts). Keeping the rules here, not
 * inside the pages, means the page code and the tests can never disagree.
 */

/** Same minimum as sign-up and the Supabase project setting (10 characters). */
export const MIN_PASSWORD_LENGTH = 10;

/**
 * How long after opening a reset link someone may still set a new password
 * without a fresh link. Ten minutes is enough to type a password (or retry
 * after a typo) but short enough that a stolen, already-open session can't
 * be used to change the password hours later.
 */
export const RECOVERY_WINDOW_SECONDS = 10 * 60;

/**
 * checkNewPassword — takes the new password and the "type it again" copy,
 * returns an error sentence, or null when the password is acceptable.
 *
 * Why check here as well as in Supabase: a one-time reset link is used up
 * the moment we hand it to Supabase. Catching simple mistakes (too short,
 * the two boxes differ) first means a typo never wastes the link.
 */
export function checkNewPassword(password: string, confirm: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Please use a password of at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  // bcrypt (which Supabase uses to store passwords) only looks at the first
  // 72 bytes, so anything longer would quietly be cut short.
  if (new TextEncoder().encode(password).length > 72) {
    return 'Please use a password of 72 characters or fewer.';
  }
  if (password !== confirm) return 'The two passwords did not match. Please type them again.';
  return null;
}

/**
 * One entry of the "amr" (authentication methods) list inside a Supabase
 * sign-in token: how the person signed in, and when (seconds since 1970).
 */
type AmrEntry = { method?: unknown; timestamp?: unknown };

/**
 * hasFreshRecovery — takes the verified claims of the current sign-in token
 * (from supabase.auth.getClaims()) and the time now in seconds, returns true
 * only if this session was started by a password-reset link within the
 * last RECOVERY_WINDOW_SECONDS.
 *
 * Why it exists: we do NOT want every signed-in visitor to be able to set a
 * new password on /reset-password without knowing the old one; that would
 * let anyone who finds an unlocked, logged-in computer take over the
 * account. Only a session that came from the emailed link (proof the person
 * controls the inbox), and only for a short while, is allowed.
 */
export function hasFreshRecovery(claims: unknown, nowSeconds: number): boolean {
  if (!claims || typeof claims !== 'object') return false;
  const amr = (claims as { amr?: unknown }).amr;
  if (!Array.isArray(amr)) return false;
  return amr.some((entry: AmrEntry) => {
    if (!entry || entry.method !== 'recovery' || typeof entry.timestamp !== 'number') return false;
    const age = nowSeconds - entry.timestamp;
    // A timestamp from the future (clock skew) of more than a minute is odd;
    // refuse it rather than guess.
    return age >= -60 && age <= RECOVERY_WINDOW_SECONDS;
  });
}

/**
 * looksLikeTokenHash — takes the raw token_hash value from the reset link,
 * returns true when it has the shape Supabase uses (letters, digits, "-"
 * and "_", not absurdly long).
 *
 * Why: the value comes from the address bar, so anyone can type anything.
 * Refusing odd input early keeps junk away from Supabase and our logs.
 */
export function looksLikeTokenHash(raw: string | null | undefined): raw is string {
  return typeof raw === 'string' && /^[A-Za-z0-9_-]{16,128}$/.test(raw);
}
