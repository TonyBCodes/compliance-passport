/**
 * actions.ts — the buttons on the "confirm" and "stop" pages that reminder
 * emails link to (/email/confirm/<token> and /email/stop/<token>).
 *
 * Nobody is signed in on these pages: the person proves they own the
 * address by having the email with the signed link. So every action:
 *   1. checks the token again (signature, kind, expiry), and that the
 *      contact still has the address the link was sent to
 *      (loadContactForLink);
 *   2. asks the database's own server-only function to make the change
 *      (confirm_contact or stop_contact_emails), which refuses to confirm
 *      an address that asked to stop;
 *   3. shows a plain result page.
 *
 * WHY A BUTTON AND NOT JUST THE LINK
 *   Some email security scanners open every link in an email. If opening
 *   the link confirmed the address, a scanner could "confirm" for a person
 *   who never saw the email. Opening the page changes nothing; only
 *   pressing the button does (and Next.js checks the button press came
 *   from our own page).
 */
'use server';

import { redirect } from 'next/navigation';
import { serverClient } from '@/lib/server/documents';
import { loadContactForLink } from '@/lib/server/reminders';

/** Where each outcome is explained. */
const done = (result: 'confirmed' | 'declined' | 'stopped' | 'invalid') => redirect(`/email/done?result=${result}`);

/** confirmAddress — "Yes, send me reminders". Form fields: token. */
export async function confirmAddress(form: FormData): Promise<void> {
  const contact = await loadContactForLink('contact_confirm', String(form.get('token') ?? ''));
  if (!contact) return done('invalid');
  const { data, error } = await serverClient().rpc('confirm_contact', { p_contact_id: contact.id });
  if (error || data !== true) return done('invalid');
  return done('confirmed');
}

/** declineAddress — "No, this is not me". Form fields: token. */
export async function declineAddress(form: FormData): Promise<void> {
  const contact = await loadContactForLink('contact_confirm', String(form.get('token') ?? ''));
  if (!contact) return done('invalid');
  const { error } = await serverClient().rpc('stop_contact_emails', { p_contact_id: contact.id, p_reason: 'declined' });
  return done(error ? 'invalid' : 'declined');
}

/** stopEmails — "Stop these emails" (from a reminder). Form fields: token. */
export async function stopEmails(form: FormData): Promise<void> {
  const contact = await loadContactForLink('contact_stop', String(form.get('token') ?? ''));
  if (!contact) return done('invalid');
  const { error } = await serverClient().rpc('stop_contact_emails', { p_contact_id: contact.id, p_reason: 'stopped' });
  return done(error ? 'invalid' : 'stopped');
}
