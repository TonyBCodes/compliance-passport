/**
 * safe-next.ts — cleans the "?next=" value used to send people back after login.
 *
 * Why: if we blindly redirected to whatever "next" says, a trickster could
 * send someone a login link that bounces them to a fake site afterwards
 * (an "open redirect"). We only allow paths inside our own site.
 *
 * The tricky part: browsers quietly delete tabs and line breaks from web
 * addresses, and treat "\" like "/". So "/<tab>/evil.com" looks like a
 * harmless path to a simple check, but the browser turns it into
 * "//evil.com", which means "go to evil.com". The security review of
 * Dec 15, 2026 (US Eastern) found that gap, so we now also refuse any
 * control character or backslash, and finally ask the URL parser itself
 * where the path would really lead.
 */

/** A made-up origin used only to test where a path would lead. */
const PROBE_ORIGIN = 'https://docredi.invalid';

/**
 * safeNext — takes the raw "next" value (maybe missing), returns a safe path.
 * Allows only paths that start with a single "/" and stay on our own site.
 * Anything else becomes "/app".
 */
export function safeNext(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) return '/app';
  // Control characters (tab, line breaks, etc.: codes 0-31 and 127) and
  // backslashes have no place in our own paths, and browsers rewrite them.
  if (/[\u0000-\u001f\u007f\\]/.test(raw)) return '/app';
  // Belt and braces: let the standard URL parser resolve it against a fake
  // origin. If the result is on any other origin, it would leave the site.
  try {
    if (new URL(raw, PROBE_ORIGIN).origin !== PROBE_ORIGIN) return '/app';
  } catch {
    return '/app';
  }
  return raw;
}
