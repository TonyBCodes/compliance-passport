/**
 * route.ts (/api/cron/documents) — the daily document clean-up job.
 * Vercel's scheduler calls it once a day (see web/vercel.json); nothing
 * else should.
 *
 * WHY THIS EXISTS (security audit, Fri Dec 18, 2026 ET)
 *   The rules for how long we keep an uploaded original were written and
 *   tested (src/documents/review.ts), but nothing ever ran them. So:
 *     - an upload nobody reviewed would sit in storage forever, and
 *     - a kept original would never be deleted when its time was up.
 *   House rule 5 is "hold less data", so this job runs both every day:
 *     1. purgeUnreviewed: deletes originals still waiting for review after
 *        30 days (the row stays, marked "expired_unreviewed", so the person
 *        can see what happened and upload again);
 *     2. purgeExpiredOriginals: deletes kept originals whose retention
 *        period is over (for example once a staff member's last day is
 *        recorded and the pack's keep-for period has passed).
 *   Only the stored files are deleted. The dates that were approved, and
 *   the audit log of who reviewed what, stay.
 *
 * WHAT IT CHECKS FIRST
 *   1. The caller knows CRON_SECRET (lib/cron-auth.ts), like the reminder job.
 *   2. Uploads are set up (the same settings the upload page needs). If not,
 *      there is nothing stored to clean up, and it says so.
 *
 * WHAT IT RETURNS
 *   Two counts only. Never a name, an id or file details, because this
 *   answer ends up in Vercel's logs.
 */
import { purgeExpiredOriginals, purgeUnreviewed } from '@engine-src/documents/review';
import { isCronCaller } from '@/lib/cron-auth';
import { documentServices, documentSetup } from '@/lib/server/documents';

export const dynamic = 'force-dynamic';
// Deleting files one by one can take a while once there are many.
export const maxDuration = 300;

/** How many days an upload may wait for a person before its file is deleted. */
const MAX_DAYS_WAITING_FOR_REVIEW = 30;

/** GET — runs the clean-up once. Takes the request; returns counts as JSON. */
export async function GET(request: Request) {
  if (!isCronCaller(request.headers.get('authorization'), process.env.CRON_SECRET)) {
    return new Response('Unauthorized', { status: 401 });
  }

  const setup = documentSetup();
  if (!setup.ready) return Response.json({ ran: false, reason: 'uploads are not set up', missing: setup.missing });

  // The server connection only: nobody is signed in, and the database's
  // review guard lets the server do housekeeping (mark an upload expired,
  // delete an original) but never approve or reject anything.
  const services = documentServices();
  const deps = { repo: services.repo, store: services.store };
  const unreviewed = await purgeUnreviewed(deps, MAX_DAYS_WAITING_FOR_REVIEW);
  const expired = await purgeExpiredOriginals(deps);

  const summary = { unreviewed_files_deleted: unreviewed, expired_originals_deleted: expired };
  console.log('document clean-up', JSON.stringify(summary));
  return Response.json({ ran: true, ...summary });
}
