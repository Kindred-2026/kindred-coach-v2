import type { Streak } from "./checkins.ts";
import { addDays, daysBetween } from "./day.ts";

/**
 * The one definition of a streak, used for check-ins and for every habit.
 *
 * `days` are the days something was done, in any order. The current streak runs up to
 * today, or up to yesterday while today has not been done yet: a streak is not lost
 * each morning, only once a whole day has gone by. Days after `today` are ignored.
 */
export function streakOf(days: Iterable<string>, today: string): Streak {
  const done = new Set<string>();
  for (const day of days) if (day <= today) done.add(day);

  let current = 0;
  for (let day = done.has(today) ? today : addDays(today, -1); done.has(day); ) {
    current++;
    day = addDays(day, -1);
  }

  let longest = 0;
  let run = 0;
  let previous: string | null = null;
  for (const day of [...done].sort()) {
    run = previous !== null && daysBetween(previous, day) === 1 ? run + 1 : 1;
    if (run > longest) longest = run;
    previous = day;
  }
  return { current, longest };
}
