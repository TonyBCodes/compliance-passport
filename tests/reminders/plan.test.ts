/**
 * plan.test.ts — when reminders go out, using the Michigan AFC pack's
 * schedule (30, 14, 7 and 1 day before, plus 0 = the expired alert, at
 * 09:30 local).
 *
 * The example: a CPR card good through Sunday, Jan 31, 2027 lapses on
 * Monday, Feb 1. In Detroit in winter (EST, UTC-5), 9:30 AM is 14:30 UTC;
 * in summer (EDT, UTC-4) it is 13:30 UTC.
 */
import { describe, expect, it } from 'vitest';
import type { RequirementResult } from '../../src/engine/types.js';
import { planReminders, reminderKey, type ReminderContact } from '../../src/reminders/plan.js';
import { localClock, localTimeToUtc } from '../../src/reminders/time.js';

const SCHEDULE = { days_before: [30, 14, 7, 1, 0], send_time_local: '09:30' };
const SUBJECT = { company_id: 'co-1', subject_id: 'person-1', display_name: 'Jane D.', time_zone: 'America/Detroit' };
const EMAIL: ReminderContact = { id: 'c-email', channel: 'email', address: 'jane@example.com', time_zone: null, sms_consent_at: null, opted_out_at: null, confirmed_at: new Date('2026-12-01') };

/** A result for a held card good through validUntil. */
function held(validUntil: string, status: RequirementResult['status'] = 'met'): RequirementResult {
  return {
    requirement_id: 'mi-afc.dcs.cpr',
    name: 'CPR',
    status,
    due_on: null,
    valid_until: validUntil,
    days_until_expiry: null,
    credential_id: 'cred-1',
    verification_level: 3,
    reasons: [],
    warnings: [],
  };
}

/** Plans for one moment, with the email contact unless others are given. */
function plan(nowIso: string, results: RequirementResult[], extra: Partial<Parameters<typeof planReminders>[0]> = {}) {
  return planReminders({
    now: new Date(nowIso),
    subject: SUBJECT,
    results,
    schedule: SCHEDULE,
    contacts: [EMAIL],
    sent: new Set(),
    ...extra,
  });
}

describe('time zone arithmetic', () => {
  it('finds 9:30 AM Detroit in winter and in summer', () => {
    expect(localTimeToUtc('2027-01-02', '09:30', 'America/Detroit').toISOString()).toBe('2027-01-02T14:30:00.000Z');
    expect(localTimeToUtc('2027-07-02', '09:30', 'America/Detroit').toISOString()).toBe('2027-07-02T13:30:00.000Z');
  });

  it('handles the day the clocks change (Sunday, Mar 14, 2027)', () => {
    expect(localTimeToUtc('2027-03-14', '09:30', 'America/Detroit').toISOString()).toBe('2027-03-14T13:30:00.000Z');
    expect(localTimeToUtc('2027-11-07', '09:30', 'America/Detroit').toISOString()).toBe('2027-11-07T14:30:00.000Z');
  });

  it('works for other zones too', () => {
    expect(localTimeToUtc('2027-01-02', '09:30', 'America/Los_Angeles').toISOString()).toBe('2027-01-02T17:30:00.000Z');
    expect(localClock(new Date('2027-01-02T14:30:00Z'), 'America/New_York')).toBe(9 * 60 + 30);
  });
});

describe('reminder tiers come from the rule pack', () => {
  it('sends the 30-day reminder at 9:30 AM local, 30 days before the lapse date', () => {
    const [r] = plan('2027-01-02T14:30:00Z', [held('2027-01-31')]);
    expect(r).toMatchObject({ days_before: 30, days_left: 30, lapse_on: '2027-02-01', kind: 'ends', date_shown: '2027-01-31' });
    expect(r!.scheduled_for.toISOString()).toBe('2027-01-02T14:30:00.000Z');
    expect(r!.key).toBe(reminderKey('c-email', 'person-1', 'mi-afc.dcs.cpr', '2027-02-01', 30));
  });

  it.each([
    ['2027-01-18T14:30:00Z', 14],
    ['2027-01-25T14:30:00Z', 7],
    ['2027-01-31T14:30:00Z', 1],
    ['2027-02-01T14:30:00Z', 0],
  ])('at %s the %i-day tier is due', (now, tier) => {
    const [r] = plan(now, [held('2027-01-31', tier === 0 ? 'expired' : 'expiring_soon')]);
    expect(r?.days_before).toBe(tier);
  });

  it('sends nothing before 9:30 AM local, even on the right day', () => {
    expect(plan('2027-01-02T14:29:00Z', [held('2027-01-31')])).toEqual([]);
  });

  it('sends nothing during quiet hours (8 PM local onward)', () => {
    expect(plan('2027-01-03T01:00:00Z', [held('2027-01-31')])).toEqual([]); // 8:00 PM Jan 2 in Detroit
  });

  it('sends nothing when the lapse date is further out than the first tier', () => {
    expect(plan('2026-12-15T15:00:00Z', [held('2027-01-31')])).toEqual([]);
  });

  it('never repeats a reminder already sent', () => {
    const sent = new Set([reminderKey('c-email', 'person-1', 'mi-afc.dcs.cpr', '2027-02-01', 30)]);
    expect(plan('2027-01-05T15:00:00Z', [held('2027-01-31')], { sent })).toEqual([]);
  });

  it('catches up later the same day if the 9:30 run was missed', () => {
    const [r] = plan('2027-01-02T19:00:00Z', [held('2027-01-31')]); // 2 PM Detroit
    expect(r?.days_before).toBe(30);
  });

  it('a card added late gets one reminder for the current tier, with the true days left', () => {
    const results = [held('2027-01-31', 'expiring_soon')];
    const planned = plan('2027-01-27T15:00:00Z', results); // 5 days left
    expect(planned).toHaveLength(1);
    expect(planned[0]).toMatchObject({ days_before: 7, days_left: 5 });
  });

  it('sends one expired alert, even if the card lapsed long ago, and nothing more', () => {
    const results = [held('2026-06-30', 'expired')];
    const [alert] = plan('2027-01-05T15:00:00Z', results);
    expect(alert).toMatchObject({ days_before: 0, lapse_on: '2026-07-01' });
    expect(plan('2027-01-06T15:00:00Z', results, { sent: new Set([alert!.key]) })).toEqual([]);
  });

  it('a renewal moves the lapse date, so the old reminders stop', () => {
    // The card was renewed through 2029: nothing is due in January 2027.
    expect(plan('2027-01-25T14:30:00Z', [held('2029-01-31')])).toEqual([]);
  });

  it('reminds about something never held, counting to its due date', () => {
    const due: RequirementResult = { ...held('2027-01-31'), status: 'upcoming', valid_until: null, due_on: '2027-01-15', credential_id: null };
    const [r] = plan('2027-01-08T15:00:00Z', [due]);
    expect(r).toMatchObject({ kind: 'due', lapse_on: '2027-01-15', days_before: 7 });
  });

  it('skips statuses with nothing to remind about', () => {
    for (const status of ['not_applicable', 'needs_review', 'blocked', 'not_evaluated'] as const) {
      expect(plan('2027-01-25T14:30:00Z', [held('2027-01-31', status)])).toEqual([]);
    }
  });
});

describe('who gets a reminder', () => {
  it('respects opt-outs, and texts need recorded consent', () => {
    const optedOut = { ...EMAIL, id: 'c2', opted_out_at: new Date() };
    const noConsent: ReminderContact = { ...EMAIL, id: 'c3', channel: 'sms', address: '+13135550100' };
    const consented: ReminderContact = { ...noConsent, id: 'c4', sms_consent_at: new Date() };
    const planned = plan('2027-01-25T14:30:00Z', [held('2027-01-31')], { contacts: [optedOut, noConsent, consented] });
    expect(planned.map((r) => r.contact.id)).toEqual(['c4']);
  });

  it('emails go only to confirmed addresses (owner rule, Dec 16, 2026 ET)', () => {
    const waiting = { ...EMAIL, id: 'c-waiting', confirmed_at: null };
    const planned = plan('2027-01-25T14:30:00Z', [held('2027-01-31')], { contacts: [waiting, EMAIL] });
    expect(planned.map((r) => r.contact.id)).toEqual(['c-email']);
  });

  it('uses the recipient\'s own time zone when they have one', () => {
    const westCoast = { ...EMAIL, id: 'c-la', time_zone: 'America/Los_Angeles' };
    // 14:30 UTC is 9:30 in Detroit but only 6:30 in Los Angeles.
    const planned = plan('2027-01-25T14:30:00Z', [held('2027-01-31')], { contacts: [EMAIL, westCoast] });
    expect(planned.map((r) => r.contact.id)).toEqual(['c-email']);
    expect(plan('2027-01-25T17:30:00Z', [held('2027-01-31')], { contacts: [westCoast] })).toHaveLength(1);
  });
});
