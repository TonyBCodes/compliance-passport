/**
 * email-hint.ts — hides most of an email address's name part, the same way
 * the database's preview_company_invite does (migration 20261225000000):
 * "office@maple.example" -> "o***@maple.example".
 * Used to compare the logged-in address with a team invite's hint.
 */

/** emailHint — takes an email, returns its hint (lower case). */
export function emailHint(email: string): string {
  const e = email.trim().toLowerCase();
  const at = e.indexOf('@');
  if (at < 1) return '';
  return `${e[0]}***${e.slice(at)}`;
}
