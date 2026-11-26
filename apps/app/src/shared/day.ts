/**
 * Calendar days, written YYYY-MM-DD.
 *
 * A check-in belongs to a day as the person lived it: the date on their own device
 * when they wrote it. The server never works that date out for them. A stored time
 * zone goes stale when someone travels, and a server clock is in the wrong place
 * for almost everyone, so the browser says which day it is and the server only
 * checks that the answer is possible (`dayStatus`, `couldBeToday`).
 */

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HOUR = 60 * 60 * 1000;

const fromDay = (day: string) => new Date(`${day}T00:00:00Z`);
const toDay = (date: Date) => date.toISOString().slice(0, 10);

// Far earlier than anything a person could have recorded, and safely inside the range
// of dates the database can hold (it has no year 0).
const EARLIEST_DAY = "1900-01-01";

/** True for a real calendar date in the form YYYY-MM-DD. */
export function isDay(value: string): boolean {
  if (!DAY.test(value) || value < EARLIEST_DAY) return false;
  const date = fromDay(value);
  // A date that does not exist, such as 30 February, is read as a later one.
  return !Number.isNaN(date.getTime()) && toDay(date) === value;
}

/** The day `count` days after `day`, or before it when `count` is negative. */
export function addDays(day: string, count: number): string {
  const date = fromDay(day);
  date.setUTCDate(date.getUTCDate() + count);
  return toDay(date);
}

/** How many days `to` is after `from`. Negative when it is before. */
export function daysBetween(from: string, to: string): number {
  return Math.round((fromDay(to).getTime() - fromDay(from).getTime()) / (24 * HOUR));
}

/** The date on this device at this moment. */
export function deviceDay(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * How far back a check-in can still be filled in or changed. Long enough to catch up
 * after a weekend away; short enough that the record stays what was felt at the time.
 */
export const DAYS_OPEN_FOR_CHANGES = 7;

/*
 * At any moment the date differs around the world. The furthest-ahead clocks are 14
 * hours ahead of UTC and the furthest-behind are 12 hours behind it.
 */
const latestDayAnywhere = (now: Date) => toDay(new Date(now.getTime() + 14 * HOUR));
const earliestDayAnywhere = (now: Date) => toDay(new Date(now.getTime() - 12 * HOUR));

/**
 * Whether a check-in for `day` can be written right now:
 *
 * - "not_started": the day has not begun anywhere on Earth yet.
 * - "open": it is today or one of the few days before it, for someone, somewhere.
 * - "closed": it is further back than that. It can be read and deleted, not changed.
 */
export function dayStatus(day: string, now: Date = new Date()): "not_started" | "open" | "closed" {
  if (day > latestDayAnywhere(now)) return "not_started";
  return day >= addDays(earliestDayAnywhere(now), -DAYS_OPEN_FOR_CHANGES) ? "open" : "closed";
}

/** True if `day` could be today for someone, somewhere, right now. */
export function couldBeToday(day: string, now: Date = new Date()): boolean {
  return isDay(day) && day <= latestDayAnywhere(now) && day >= earliestDayAnywhere(now);
}
