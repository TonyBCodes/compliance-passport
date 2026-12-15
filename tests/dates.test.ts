/**
 * dates.test.ts — checks the calendar-date helpers, especially the tricky
 * edges: month ends, leap years, quarters, and "today" across time zones.
 */
import { describe, expect, it } from 'vitest';
import {
  addMonths,
  addPeriod,
  daysBetween,
  endOfCalendarPeriod,
  isIsoDate,
  subtractPeriod,
  todayIn,
} from '../src/engine/dates.js';

describe('dates', () => {
  it('accepts real dates and refuses impossible ones', () => {
    expect(isIsoDate('2028-02-29')).toBe(true); // leap year
    expect(isIsoDate('2027-02-29')).toBe(false);
    expect(isIsoDate('2027-13-01')).toBe(false);
    expect(isIsoDate('12/15/2026')).toBe(false);
  });

  it('adds months without spilling into the next month', () => {
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonths('2026-12-15', 6)).toBe('2027-06-15');
  });

  it('adds and subtracts periods in the units rules use', () => {
    expect(addPeriod('2026-03-01', { years: 2 })).toBe('2028-03-01');
    expect(addPeriod('2026-01-05', { days: 30 })).toBe('2026-02-04');
    expect(subtractPeriod('2026-12-15', { days: 30 })).toBe('2026-11-15');
  });

  it('finds the end of a calendar quarter, month and year', () => {
    expect(endOfCalendarPeriod('2026-02-03', 'quarter')).toBe('2026-03-31');
    expect(endOfCalendarPeriod('2026-12-15', 'quarter')).toBe('2026-12-31');
    expect(endOfCalendarPeriod('2028-02-10', 'month')).toBe('2028-02-29');
    expect(endOfCalendarPeriod('2026-07-04', 'year')).toBe('2026-12-31');
  });

  it('counts days between dates', () => {
    expect(daysBetween('2026-12-15', '2027-01-14')).toBe(30);
    expect(daysBetween('2026-12-15', '2026-12-01')).toBe(-14);
  });

  it("works out 'today' in the right time zone", () => {
    // 03:30 UTC on Dec 15 is still the evening of Dec 14 in New York and Detroit.
    const moment = new Date('2026-12-15T03:30:00Z');
    expect(todayIn('America/New_York', moment)).toBe('2026-12-14');
    expect(todayIn('America/Detroit', moment)).toBe('2026-12-14');
    expect(todayIn('UTC', moment)).toBe('2026-12-15');
  });
});
