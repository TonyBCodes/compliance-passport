/**
 * upload-limits.ts — daily limits on how many files one person, and one
 * company, may upload.
 *
 * WHY (security audit, Fri Dec 18, 2026 ET)
 *   Every upload costs real money and time: it is sent to our virus
 *   scanner on Fly.io and, once the AI reader is switched on, to Claude.
 *   Anyone can sign up for free, and a staff member's login can upload
 *   for their own record, so without a limit one account (or a script
 *   using it) could upload thousands of files a day, run up the bills and
 *   slow the scanner down for every customer. Real use is a handful of
 *   certificates per person per day, so these limits never get in the way
 *   of honest work.
 *
 * The counts come from the documents table (every upload attempt gets a
 * row, even refused ones), so a refused file still counts: retrying a
 * bad file in a loop is exactly what the limit is for.
 *
 * Kept free of Next.js and database code, so tests/upload-limits.test.ts
 * can run it directly.
 */

/** Most uploads one login may make in 24 hours (across all companies). */
export const MAX_UPLOADS_PER_PERSON_PER_DAY = 40;

/** Most uploads into one company in 24 hours (all its staff and admins together). */
export const MAX_UPLOADS_PER_COMPANY_PER_DAY = 400;

/**
 * uploadLimitReason — takes how many uploads this person and this company
 * made in the last 24 hours; returns null when one more is fine, or a
 * plain-English reason to show the uploader when a limit is reached.
 */
export function uploadLimitReason(counts: { person: number; company: number }): string | null {
  if (counts.person >= MAX_UPLOADS_PER_PERSON_PER_DAY) {
    return `You have uploaded ${MAX_UPLOADS_PER_PERSON_PER_DAY} files in the last 24 hours, the daily limit. Please try again tomorrow.`;
  }
  if (counts.company >= MAX_UPLOADS_PER_COMPANY_PER_DAY) {
    return `Your company has uploaded ${MAX_UPLOADS_PER_COMPANY_PER_DAY} files in the last 24 hours, the daily limit. Please try again tomorrow.`;
  }
  return null;
}
