import { addDays } from "./day.ts";

/**
 * Clock times in a named time zone, for reminders: "08:00 in America/Toronto" has to
 * become an exact moment, on days when the clocks change as well as on ordinary ones.
 *
 * Built on `Intl`, which every browser, Node and the Workers runtime share. A zone's
 * rules come from the runtime's own time zone data, never from arithmetic here.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(zone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    // Bounded: a zone can be spelled in any mix of capitals, and each spelling is a
    // new entry. Few real zones are in use at once, so starting again costs nothing.
    if (formatters.size >= 200) formatters.clear();
    formatters.set(zone, formatter);
  }
  return formatter;
}

/** True for a zone name the runtime knows, such as "America/Edmonton". */
export function isTimeZone(zone: string): boolean {
  try {
    formatterFor(zone);
    return true;
  } catch {
    return false;
  }
}

/** True for a 24-hour clock time written "HH:MM". */
export function isClockTime(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

/**
 * What a clock on the wall in `zone` shows at the moment `at`, as if those digits were
 * UTC. Comparing two of these compares wall-clock readings.
 */
function wallClock(at: Date, zone: string): number {
  const parts: Record<string, number> = {};
  for (const part of formatterFor(zone).formatToParts(at)) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  return Date.UTC(
    parts.year ?? 0,
    (parts.month ?? 1) - 1,
    parts.day ?? 1,
    parts.hour ?? 0,
    parts.minute ?? 0,
    parts.second ?? 0,
  );
}

/** The calendar day and clock time in `zone` at the moment `at`. */
export function wallTime(at: Date, zone: string): { day: string; time: string } {
  const iso = new Date(wallClock(at, zone)).toISOString();
  return { day: iso.slice(0, 10), time: iso.slice(11, 16) };
}

/**
 * The moment the clocks in `zone` read `time` on `day`.
 *
 * Two days a year have no single answer. When the clocks go forward, an hour does not
 * exist: a time inside it becomes the same number of minutes after the jump (02:30
 * becomes 03:30), so the reminder still arrives that day. When they go back, an hour
 * happens twice: the first of the two is used, so it arrives once.
 */
export function instantOf(day: string, time: string, zone: string): Date {
  const [year = 0, month = 1, date = 1] = day.split("-").map(Number);
  const [hour = 0, minute = 0] = time.split(":").map(Number);
  const wanted = Date.UTC(year, month - 1, date, hour, minute);

  // The zone's distance from UTC a day either side. Away from a clock change they are
  // equal; across one, they are the distance before and after.
  const before = offsetAt(wanted - DAY_MS, zone);
  const after = offsetAt(wanted + DAY_MS, zone);
  const exact = [wanted - before, wanted - after].filter(
    (candidate) => wallClock(new Date(candidate), zone) === wanted,
  );
  // None exact: the time is inside the missing hour, and the distance from before the
  // change lands just after it.
  return new Date(exact.length > 0 ? Math.min(...exact) : wanted - before);
}

function offsetAt(moment: number, zone: string): number {
  return wallClock(new Date(moment), zone) - moment;
}

/**
 * The first time the clocks in `zone` read `time` strictly after `after`, and the
 * calendar day there that it was asked for (see `dayAskedFor`).
 */
export function nextOccurrence(time: string, zone: string, after: Date): { at: Date; day: string } {
  // Yesterday first: where a clock change pushes a late-night time past midnight,
  // yesterday's can still be to come. Then today, or tomorrow if today's has passed.
  // One more try covers a zone that skips a whole calendar day, which has happened
  // when a country crossed the date line.
  let day = addDays(wallTime(after, zone).day, -1);
  for (let tries = 0; tries < 4; tries++) {
    const at = instantOf(day, time, zone);
    if (at.getTime() > after.getTime()) return { at, day };
    day = addDays(day, 1);
  }
  throw new Error("No next occurrence found");
}

/**
 * The calendar day a clock time was asked for, given the moment it came to.
 *
 * Nearly always the day the clocks show at that moment. The exception is a zone whose
 * missing hour ends at midnight: 23:30 on the night the clocks go forward happens at
 * 00:30 the next morning, and still belongs to the evening it was meant for.
 */
export function dayAskedFor(at: Date, time: string, zone: string): string {
  const shown = wallTime(at, zone).day;
  for (const day of [shown, addDays(shown, -1)]) {
    if (instantOf(day, time, zone).getTime() === at.getTime()) return day;
  }
  return shown;
}
