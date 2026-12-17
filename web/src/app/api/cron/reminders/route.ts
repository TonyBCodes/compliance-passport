/**
 * route.ts (/api/cron/reminders) — the daily reminder job's front door.
 * Vercel's scheduler calls it (see web/vercel.json); nothing else should.
 *
 * WHAT IT CHECKS BEFORE DOING ANYTHING
 *   1. The caller knows CRON_SECRET. Vercel sends it as
 *      "Authorization: Bearer <secret>" on every scheduled run. Anyone else
 *      gets "401 Unauthorized" and nothing happens. The comparison takes
 *      the same time whether the guess is close or not, so the secret
 *      cannot be guessed letter by letter.
 *   2. REMINDERS_ENABLED is "true": an off switch the owner can flip in
 *      Vercel without a code change.
 *   3. Every setting the job needs is present (names only are reported).
 *
 * WHAT IT RETURNS
 *   Counts only (records checked, emails sent, reminders sent, failed and
 *   held). Never an address, a name or an error with personal data in it,
 *   because this answer ends up in Vercel's logs.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { runReminders } from '@engine-src/reminders/run';
import { getBrand } from '@/config/brand';
import { serverClient } from '@/lib/server/documents';
import { emailSender } from '@/lib/server/email';
import { linkSettings, reminderSetup, SupabaseReminderRepository } from '@/lib/server/reminders';

export const dynamic = 'force-dynamic';
// The job may take a while with many companies; Vercel allows up to 300
// seconds on every plan for Node.js functions.
export const maxDuration = 300;

/**
 * sameSecret — takes what the caller sent and the real secret, returns
 * true only if they match. Both are hashed first so the comparison has a
 * fixed length and fixed timing.
 */
function sameSecret(given: string, expected: string): boolean {
  const a = createHash('sha256').update(given).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

/** GET — runs the reminder job once. Takes the request; returns counts as JSON. */
export async function GET(request: Request) {
  const cronSecret = process.env.CRON_SECRET;
  const auth = request.headers.get('authorization') ?? '';
  if (!cronSecret || cronSecret.length < 16 || !sameSecret(auth, `Bearer ${cronSecret}`)) {
    return new Response('Unauthorized', { status: 401 });
  }

  const setup = reminderSetup();
  if (!setup.enabled) return Response.json({ ran: false, reason: 'REMINDERS_ENABLED is not "true"' });
  if (!setup.ready) return Response.json({ ran: false, reason: 'settings missing', missing: setup.missing }, { status: 503 });

  const links = linkSettings()!;
  const summary = await runReminders({
    repo: new SupabaseReminderRepository(serverClient()),
    email: emailSender()!,
    // Text messages are not switched on yet (Twilio and its US
    // registration come later), so none are sent.
    linkSecret: links.secret,
    appBaseUrl: links.baseUrl,
    brand: getBrand().name,
  });
  console.log('reminder run', JSON.stringify(summary));
  return Response.json({ ran: true, ...summary });
}
