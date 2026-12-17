/**
 * addresses.ts — small helpers for email addresses used by reminders.
 *
 * WHY THIS FILE EXISTS
 *   The daily caps and the "stop" list (migration
 *   20261223000000_reminder_caps_and_confirmed_contacts.sql) never store an
 *   address, only its fingerprint: a SHA-256 of the lower-cased, trimmed
 *   address. The confirm and stop links carry a short piece of that same
 *   fingerprint, so a link made for one address stops working if an admin
 *   changes the contact to a different address. Both sides must compute
 *   the fingerprint the same way; tests/db/reminder-contacts.test.ts checks
 *   this file against the database's app.email_fingerprint().
 */
import { createHash } from 'node:crypto';

/** normalizeAddress — "  Jane@Example.COM " becomes "jane@example.com". */
export function normalizeAddress(address: string): string {
  return address.trim().toLowerCase();
}

/**
 * addressFingerprint — takes an email address, returns its SHA-256
 * fingerprint as 64 hex characters (same as app.email_fingerprint).
 */
export function addressFingerprint(address: string): string {
  return createHash('sha256').update(normalizeAddress(address), 'utf8').digest('hex');
}

/**
 * shortFingerprint — the first 16 hex characters of the fingerprint, for
 * links. Enough to tell addresses apart; reveals nothing readable.
 */
export function shortFingerprint(address: string): string {
  return addressFingerprint(address).slice(0, 16);
}
