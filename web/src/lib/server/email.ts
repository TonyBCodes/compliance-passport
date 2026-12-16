/**
 * email.ts — how the web app sends a one-off email (for now, the sign-in
 * invite to a staff member). Reminder emails use the same Resend sender
 * from the reminder job.
 *
 * SETTINGS (Vercel environment variables, never in code: house rule 6)
 *   RESEND_API_KEY  the Resend API key (a "sending access" key is enough)
 *   RESEND_FROM     the "from" address, e.g. "Docredi <no-reply@docredi.com>"
 *                   on the domain verified in Resend
 * When either is missing, emailSender() returns null and the app says that
 * emailing is not switched on yet. The copy-a-link invite still works.
 */
import 'server-only';
import { ResendEmailSender, type EmailSender } from '@engine-src/reminders/senders';

/**
 * emailSender — takes nothing, returns a ready Resend sender, or null when
 * the settings above are not filled in yet. Never logs or returns the key.
 */
export function emailSender(env: NodeJS.ProcessEnv = process.env): EmailSender | null {
  const key = env.RESEND_API_KEY;
  const from = env.RESEND_FROM;
  if (!key || !from) return null;
  return new ResendEmailSender(key, from);
}
