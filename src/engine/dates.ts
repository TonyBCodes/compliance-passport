/**
 * dates.ts — small helpers for "calendar dates" (a day, with no time of day).
 *
 * WHY THIS FILE EXISTS
 *   Credentials expire on a DAY written by the issuer ("Expires 03/31/2027"),
 *   in the issuer's own time zone. House rule 8 says we store that local date
 *   plus the time zone, and never turn it into a moment in UTC. If we did,
 *   a card that expires on March 31 in Michigan could show up as March 30 or
 *   April 1 for someone in another zone.
 *
 *   So the engine works with plain strings shaped "YYYY-MM-DD" (called an
 *   IsoDate below). These helpers do math on them without ever involving a
 *   time zone. Internally they use JavaScript's Date in UTC only as a
 *   calculator, because UTC has no daylight-saving jumps.
 */

/** A calendar date written "YYYY-MM-DD", for example "2027-03-31". */
export type IsoDate = string;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * isIsoDate — checks that a string is a real calendar date.
 * Takes: any string. Returns: true for "2027-02-28", false for "2027-02-30".
 * Why: rule packs and uploads are typed by people (or read by AI), so we
 * reject impossible dates up front instead of letting them cause odd results.
 */
export function isIsoDate(value: string): boolean {
  const m = ISO_DATE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const asDate = new Date(Date.UTC(y, mo - 1, d));
  // If the day overflowed (Feb 30 -> Mar 2), the parts will not match back.
  return (
    asDate.getUTCFullYear() === y &&
    asDate.getUTCMonth() === mo - 1 &&
    asDate.getUTCDate() === d
  );
}

/** Turns an IsoDate into a UTC Date at midnight, for arithmetic only. */
function toUtc(date: IsoDate): Date {
  if (!isIsoDate(date)) throw new Error(`Not a valid date: "${date}"`);
  const [y, mo, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, mo! - 1, d!));
}

/** Turns a UTC-midnight Date back into "YYYY-MM-DD". */
function fromUtc(date: Date): IsoDate {
  return date.toISOString().slice(0, 10);
}

/**
 * addDays — moves a date forward (positive) or back (negative) by whole days.
 * Takes: a date and a number of days. Returns: the new date.
 */
export function addDays(date: IsoDate, days: number): IsoDate {
  const d = toUtc(date);
  d.setUTCDate(d.getUTCDate() + days);
  return fromUtc(d);
}

/**
 * addMonths — moves a date by whole months, keeping the day of the month
 * where possible.
 * Takes: a date and a number of months. Returns: the new date.
 * Why the special case: "one month after January 31" has no February 31, so
 * we use the last day of the target month (Feb 28 or 29). This matches how
 * people read "valid for 1 month" and avoids silently jumping into March.
 */
export function addMonths(date: IsoDate, months: number): IsoDate {
  const d = toUtc(date);
  const day = d.getUTCDate();
  // Go to the 1st of the target month first so nothing overflows.
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0),
  ).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return fromUtc(d);
}

/**
 * addPeriod — adds a { days?, months?, years? } amount to a date.
 * Takes: a date and a period. Returns: the new date.
 * Why: rule packs describe periods in the words the rule uses ("2 years",
 * "30 days"), so the engine accepts all three units. Years are 12 months.
 */
export function addPeriod(
  date: IsoDate,
  period: { days?: number; months?: number; years?: number },
): IsoDate {
  let out = date;
  const months = (period.months ?? 0) + 12 * (period.years ?? 0);
  if (months) out = addMonths(out, months);
  if (period.days) out = addDays(out, period.days);
  return out;
}

/**
 * subtractPeriod — the same as addPeriod, but backwards in time.
 * Used for "issued no more than 30 days BEFORE the application".
 */
export function subtractPeriod(
  date: IsoDate,
  period: { days?: number; months?: number; years?: number },
): IsoDate {
  return addPeriod(date, {
    days: -(period.days ?? 0),
    months: -(period.months ?? 0),
    years: -(period.years ?? 0),
  });
}

/**
 * compareDates — sorts two dates.
 * Returns: a negative number if a is earlier, 0 if the same day, positive if
 * a is later. Because "YYYY-MM-DD" strings sort the same way as the dates
 * they name, a plain string comparison is enough.
 */
export function compareDates(a: IsoDate, b: IsoDate): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** daysBetween — whole days from a to b (positive when b is later). */
export function daysBetween(a: IsoDate, b: IsoDate): number {
  return Math.round((toUtc(b).getTime() - toUtc(a).getTime()) / 86_400_000);
}

/**
 * endOfCalendarPeriod — the last day of the month, quarter or year that
 * contains a date.
 * Takes: a date and "month" | "quarter" | "year". Returns: that last day.
 * Why: some rules say "once in each calendar quarter" (Michigan AFC
 * emergency instruction). A completion on Feb 3 then counts until Mar 31.
 */
export function endOfCalendarPeriod(
  date: IsoDate,
  period: 'month' | 'quarter' | 'year',
): IsoDate {
  const d = toUtc(date);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth(); // 0 = January
  let lastMonth: number;
  if (period === 'month') lastMonth = m;
  else if (period === 'quarter') lastMonth = Math.floor(m / 3) * 3 + 2;
  else lastMonth = 11;
  // Day 0 of the following month is the last day of lastMonth.
  return fromUtc(new Date(Date.UTC(y, lastMonth + 1, 0)));
}

/**
 * todayIn — today's date in a given time zone, such as "America/Detroit".
 * Takes: an IANA time-zone name and, optionally, the moment to use (for
 * tests). Returns: that zone's calendar date at that moment.
 * Why: "is this card expired today?" depends on whose today. The caller
 * passes the issuer's or the home's zone so 11 p.m. in Detroit is not
 * mistaken for tomorrow just because the server runs on UTC.
 */
export function todayIn(timeZone: string, now: Date = new Date()): IsoDate {
  // The "en-CA" locale happens to format dates as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}
