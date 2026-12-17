/**
 * plan.ts — decides which reminders should go out right now. Pure logic:
 * no database, no email, no clock of its own, so it is easy to test.
 *
 * THE SCHEDULE COMES FROM THE RULE PACK (house rule 3)
 *   Each pack has, for example:
 *       reminders:
 *         days_before: [30, 14, 7, 1, 0]
 *         send_time_local: "09:30"
 *   Nothing about 30 days or 9:30 is written in this code.
 *
 * KEY IDEA: THE "LAPSE DATE"
 *   The lapse date is the first local day a requirement is out of
 *   compliance:
 *     - for a credential with an end date: the day AFTER its last good day
 *       (a CPR card good through Jan 31 lapses on Feb 1)
 *     - for something never held yet: its due date (the engine counts it
 *       as missing from that day on)
 *   A tier of N days is sent N days before the lapse date. Tier 0 is sent
 *   ON the lapse date: that is the "expired" (or "overdue") alert.
 *
 * WHEN EXACTLY
 *   At or after the pack's send time, in the recipient's time zone (or the
 *   subject's, if the recipient has none), and before quiet hours start
 *   (8 PM by default; US rules forbid marketing texts late at night, and
 *   nobody wants a compliance text at 11 PM either).
 *
 * CATCH-UP, WITHOUT SPAM
 *   If the job was down at 9:30, it sends later the same day. If several
 *   tiers were missed (for example a card added 5 days before it lapses
 *   skips the 30, 14 and 7 day tiers), only the most recent tier is sent,
 *   once, with the true number of days left. Every send is remembered by
 *   a key (contact, subject, requirement, lapse date, tier), so the same
 *   reminder never goes out twice.
 *
 * RENEWALS STOP REMINDERS ON THEIR OWN
 *   The planner works from a fresh evaluation each run. When a renewal is
 *   approved, the lapse date moves (say, two years out), so the old
 *   reminders no longer match anything. Pending uploads do NOT stop
 *   reminders: until a person approves the new card, the old date stands.
 */
import { addDays, daysBetween, todayIn, type IsoDate } from '../engine/dates.js';
import type { RequirementResult, RequirementStatus } from '../engine/types.js';
import { clockMinutes, localClock, localTimeToUtc } from './time.js';

/** The pack's reminder settings (pack.reminders in the rule pack). */
export interface ReminderSchedule {
  days_before: number[];
  send_time_local: string;
}

/** The subject a set of results belongs to. */
export interface ReminderSubject {
  company_id: string;
  subject_id: string;
  display_name: string;
  time_zone: string;
}

/** One reminder recipient (a row of notification_contacts). */
export interface ReminderContact {
  id: string;
  channel: 'email' | 'sms';
  address: string;
  time_zone: string | null;
  sms_consent_at: Date | null;
  opted_out_at: Date | null;
  /**
   * When the address was confirmed (notification_contacts.confirmed_at).
   * Email reminders go only to confirmed addresses: a staff member's own
   * email and a company login's email are confirmed at once; any other
   * address only after its owner clicks our confirmation link.
   */
  confirmed_at: Date | null;
}

/** One reminder the job should send now. */
export interface PlannedReminder {
  /** Remembered after sending, so the reminder is never repeated. */
  key: string;
  subject: ReminderSubject;
  contact: ReminderContact;
  requirement_id: string;
  requirement_name: string;
  /** "ends" = a held credential runs out; "due" = never held, due by a date. */
  kind: 'ends' | 'due';
  /** The last good day (kind "ends") or the due date (kind "due"). */
  date_shown: IsoDate;
  lapse_on: IsoDate;
  /** The tier from the pack (0 = the expired/overdue alert). */
  days_before: number;
  /** True days left, in the recipient's time zone (0 or less = lapsed). */
  days_left: number;
  /** When this tier was due to go out, for the record. */
  scheduled_for: Date;
}

/**
 * Statuses that can have a reminder. Left out on purpose:
 *   not_applicable, not_evaluated   nothing to remind about
 *   needs_review                    a person must review an upload (a
 *                                   different kind of nudge, for later)
 *   blocked                         a dependency problem, shown in the app
 */
const REMINDABLE: ReadonlySet<RequirementStatus> = new Set(['met', 'expiring_soon', 'expired', 'upcoming', 'missing']);

/** Quiet hours start at 8 PM local unless told otherwise. */
export const DEFAULT_QUIET_FROM = '20:00';

/**
 * lapseOf — works out what a reminder is about for one result.
 * Returns null when there is nothing to remind about (no end date, no due date).
 */
function lapseOf(result: RequirementResult): { kind: 'ends' | 'due'; date_shown: IsoDate; lapse_on: IsoDate } | null {
  if (!REMINDABLE.has(result.status)) return null;
  if (result.valid_until && ['met', 'expiring_soon', 'expired'].includes(result.status)) {
    return { kind: 'ends', date_shown: result.valid_until, lapse_on: addDays(result.valid_until, 1) };
  }
  if (result.due_on && ['upcoming', 'missing'].includes(result.status)) {
    return { kind: 'due', date_shown: result.due_on, lapse_on: result.due_on };
  }
  return null;
}

/**
 * canReach — true if we may contact this person on this channel now.
 * Opted-out contacts never get messages; texts need recorded consent, and
 * emails need a confirmed address (owner's rule, Dec 16, 2026 ET).
 */
export function canReach(contact: ReminderContact): boolean {
  if (contact.opted_out_at) return false;
  if (contact.channel === 'sms' && !contact.sms_consent_at) return false;
  if (contact.channel === 'email' && !contact.confirmed_at) return false;
  return true;
}

/** reminderKey — the "already sent?" key. Same parts as the database's unique index. */
export function reminderKey(contactId: string, subjectId: string, requirementId: string, lapseOn: IsoDate, daysBefore: number): string {
  return [contactId, subjectId, requirementId, lapseOn, daysBefore].join('|');
}

/**
 * planReminders — the reminders to send now for one subject.
 *
 * Takes:
 *   now        the current moment
 *   subject    who the results are about
 *   results    a fresh evaluation of the subject (engine evaluate())
 *   schedule   the pack's reminder settings
 *   contacts   everyone who should hear about this subject
 *   sent       keys of reminders already sent
 *   quietFrom  local time quiet hours start (default 20:00)
 * Returns: the reminders to send, one per contact per requirement at most.
 */
export function planReminders(args: {
  now: Date;
  subject: ReminderSubject;
  results: RequirementResult[];
  schedule: ReminderSchedule;
  contacts: ReminderContact[];
  sent: ReadonlySet<string>;
  quietFrom?: string;
}): PlannedReminder[] {
  const { now, subject, schedule } = args;
  const tiers = [...new Set(schedule.days_before)].sort((a, b) => a - b); // smallest first
  const sendFrom = clockMinutes(schedule.send_time_local);
  const quietFrom = clockMinutes(args.quietFrom ?? DEFAULT_QUIET_FROM);
  const planned: PlannedReminder[] = [];

  for (const result of args.results) {
    const lapse = lapseOf(result);
    if (!lapse) continue;

    for (const contact of args.contacts) {
      if (!canReach(contact)) continue;
      const tz = contact.time_zone ?? subject.time_zone;

      // Only between the send time and quiet hours, in the recipient's zone.
      const clock = localClock(now, tz);
      if (clock < sendFrom || clock >= quietFrom) continue;

      // Which tier is current? The smallest tier that is at least the
      // number of days left. E.g. 5 days left with tiers 0,1,7,14,30 -> 7.
      const today = todayIn(tz, now);
      const daysLeft = daysBetween(today, lapse.lapse_on);
      const tier = tiers.find((t) => t >= Math.max(daysLeft, 0));
      if (tier === undefined) continue; // further out than the first tier
      // Already lapsed: only the pack's tier 0 (the expired alert) applies.
      if (daysLeft <= 0 && tier !== 0) continue;

      const key = reminderKey(contact.id, subject.subject_id, result.requirement_id, lapse.lapse_on, tier);
      if (args.sent.has(key)) continue;

      planned.push({
        key,
        subject,
        contact,
        requirement_id: result.requirement_id,
        requirement_name: result.name,
        kind: lapse.kind,
        date_shown: lapse.date_shown,
        lapse_on: lapse.lapse_on,
        days_before: tier,
        days_left: daysLeft,
        scheduled_for: localTimeToUtc(addDays(lapse.lapse_on, -tier), schedule.send_time_local, tz),
      });
    }
  }
  return planned;
}
