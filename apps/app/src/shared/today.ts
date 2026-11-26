/**
 * Which single thing the Today page suggests next. Kept apart from the page so that it
 * can be tested.
 *
 * The order follows the clock, not a fixed list: the evening reflection is offered in
 * the evening whatever else is undone, a skipped morning check-in is not pushed after
 * midday, and someone still up after midnight is offered yesterday's reflection, not
 * told to begin a new day.
 */
export type NextStep =
  | { kind: "close_yesterday" }
  | { kind: "morning" }
  | { kind: "evening" }
  | { kind: "habits"; left: number }
  | { kind: "gratitude" }
  /** The small hours, with yesterday closed: nothing to do until morning. */
  | { kind: "night" }
  /** Nothing is pressing. `eveningLater`: the reflection is still to come, later today. */
  | { kind: "nothing"; eveningLater: boolean };

/** Before this hour the night still belongs to the day before. */
export const NIGHT_ENDS_AT = 4;
export const MORNING_ENDS_AT = 12;
export const EVENING_STARTS_AT = 17;

export function nextStep(input: {
  /** The hour on the person's device, 0 to 23. */
  hour: number;
  morningDone: boolean;
  eveningDone: boolean;
  gratitudeDone: boolean;
  /** Habits being kept today that are not done yet. */
  habitsLeft: number;
  yesterdayEveningDone: boolean;
}): NextStep {
  if (input.hour < NIGHT_ENDS_AT) {
    return input.yesterdayEveningDone ? { kind: "night" } : { kind: "close_yesterday" };
  }
  if (input.hour < MORNING_ENDS_AT && !input.morningDone) return { kind: "morning" };
  if (input.hour >= EVENING_STARTS_AT && !input.eveningDone) return { kind: "evening" };
  if (input.habitsLeft > 0) return { kind: "habits", left: input.habitsLeft };
  if (!input.gratitudeDone) return { kind: "gratitude" };
  return { kind: "nothing", eveningLater: !input.eveningDone };
}
