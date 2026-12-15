/**
 * time.ts — turns "9:30 AM on Jan 2 in Detroit" into an exact moment, and
 * back, correctly across daylight saving time.
 *
 * WHY THIS FILE EXISTS
 *   Reminders go out at the rule pack's send time (09:30) in the
 *   recipient's own time zone (house rule 8). Servers run on UTC, and the
 *   gap between UTC and Detroit is 5 hours in winter but 4 in summer. Doing
 *   that sum by hand is a classic source of bugs, so it lives here, in one
 *   place, with tests (tests/reminders/time.test.ts).
 *   We use only the built-in Intl time-zone data, no extra library.
 */
import type { IsoDate } from '../engine/dates.js';

/**
 * offsetMinutes — how far a time zone is ahead of UTC at one moment.
 * Takes: a moment and a zone. Returns: minutes (Detroit in winter = -300).
 * How: format the moment as that zone's wall-clock time, read it back as
 * if it were UTC, and compare.
 */
function offsetMinutes(moment: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(moment);
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return Math.round((asUtc - moment.getTime()) / 60_000);
}

/**
 * localTimeToUtc — the exact moment a wall-clock time happens in a zone.
 *
 * Takes: a local date (YYYY-MM-DD), a time ("09:30") and a zone.
 * Returns: that moment as a JavaScript Date (which is always UTC inside).
 * How: guess using the zone's offset at that time of day in UTC, then
 * correct once with the offset at the guessed moment. Two passes handle
 * the days when clocks change. 9:30 AM never falls in the skipped or
 * repeated hour (those are around 2 AM), so the answer is unambiguous.
 */
export function localTimeToUtc(date: IsoDate, time: string, timeZone: string): Date {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const [hh, mm] = time.split(':').map(Number) as [number, number];
  const wallAsUtc = Date.UTC(y, m - 1, d, hh, mm);
  let guess = wallAsUtc - offsetMinutes(new Date(wallAsUtc), timeZone) * 60_000;
  guess = wallAsUtc - offsetMinutes(new Date(guess), timeZone) * 60_000;
  return new Date(guess);
}

/**
 * localClock — the wall-clock time in a zone at a moment, as minutes past
 * midnight (9:30 AM = 570). Used to check "is it send time there yet?".
 */
export function localClock(moment: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(moment);
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return get('hour') * 60 + get('minute');
}

/** clockMinutes — "09:30" becomes 570. */
export function clockMinutes(time: string): number {
  const [hh, mm] = time.split(':').map(Number) as [number, number];
  return hh * 60 + mm;
}
