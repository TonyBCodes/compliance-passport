/**
 * invite.ts — shared names for the worker invite flow.
 *
 * THE FLOW
 *   1. An admin makes a one-time link on a staff record:
 *      https://docredi.com/join?code=<random code>
 *   2. The worker opens it. /join keeps the code in a short-lived,
 *      browser-only cookie (INVITE_COOKIE) and sends them to log in, or to
 *      sign up if they have no account.
 *   3. Once they are signed in, /join/finish hands the code to the database
 *      (claim_subject_invite), which links their account to the staff
 *      record, and deletes the cookie. They land on "My documents".
 *   Keeping the code in a cookie means it survives the sign-up email step
 *   without putting it in any address that could end up in logs.
 */

/** Cookie holding an invite code between opening the link and signing in. */
export const INVITE_COOKIE = 'docredi_invite';

/** How long that cookie lasts: one day is plenty to confirm an email. */
export const INVITE_COOKIE_SECONDS = 24 * 60 * 60;

/**
 * looksLikeInviteCode — takes text, returns true if it has the shape of
 * one of our codes (base64url, 20 to 200 characters). A cheap first check;
 * the database does the real one.
 */
export function looksLikeInviteCode(code: string | null | undefined): code is string {
  return typeof code === 'string' && /^[A-Za-z0-9_-]{20,200}$/.test(code);
}

/**
 * TEAM INVITES (admins and viewers)
 *   The same idea for office staff an owner invites into the company:
 *   https://docredi.com/join/team?code=<random code>
 *   /join/team keeps the code in its own cookie (TEAM_INVITE_COOKIE), so a
 *   worker invite and a team invite opened in the same browser never mix
 *   up. Once signed in, /join/team/finish hands the code to the database
 *   (accept_company_invite), which also checks the login's email is the
 *   one the owner invited.
 */
export const TEAM_INVITE_COOKIE = 'docredi_team_invite';
