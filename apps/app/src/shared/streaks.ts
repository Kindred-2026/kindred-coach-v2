import type { Streak } from "./checkins.ts";
import { addDays, daysBetween } from "./day.ts";

/**
 * A stretch of days in a row on which something was done, first and last day included.
 * Runs handed to `streakOfRuns` must be whole: two runs never touch or overlap.
 */
export type Run = { from: string; to: string };

/**
 * The one definition of a streak, used for check-ins and for every habit.
 *
 * The current streak runs up to today, or up to yesterday while today has not been
 * done yet: a streak is not lost each morning, only once a whole day has gone by.
 * Anything after `today` is ignored.
 */
export function streakOfRuns(runs: Iterable<Run>, today: string): Streak {
  const yesterday = addDays(today, -1);
  let current = 0;
  let longest = 0;
  for (const run of runs) {
    if (run.from > today) continue;
    const to = run.to > today ? today : run.to;
    const length = daysBetween(run.from, to) + 1;
    if (length > longest) longest = length;
    if (to === today || to === yesterday) current = length;
  }
  return { current, longest };
}

/** The same, from the days themselves, in any order and with repeats. */
export function streakOf(days: Iterable<string>, today: string): Streak {
  const runs: Run[] = [];
  for (const day of [...new Set(days)].sort()) {
    const last = runs.at(-1);
    if (last !== undefined && daysBetween(last.to, day) === 1) last.to = day;
    else runs.push({ from: day, to: day });
  }
  return streakOfRuns(runs, today);
}
