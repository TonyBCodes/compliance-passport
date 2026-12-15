/**
 * safe-next.ts — cleans the "?next=" value used to send people back after login.
 *
 * Why: if we blindly redirected to whatever "next" says, a trickster could
 * send someone a login link that bounces them to a fake site afterwards
 * (an "open redirect"). We only allow paths inside our own site.
 */

/**
 * safeNext — takes the raw "next" value (maybe missing), returns a safe path.
 * Allows only paths that start with a single "/" (so not "//evil.com" or
 * "https://..."). Anything else becomes "/app".
 */
export function safeNext(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return '/app';
  return raw;
}
