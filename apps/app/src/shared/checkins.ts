/** Choices, limits and shapes the check-in screens and the server both rely on. */

/** "How clear is your mind right now?", lightest first. */
export const MENTAL_LOADS = ["clear", "scattered", "heavy", "overwhelmed"] as const;
export type MentalLoad = (typeof MENTAL_LOADS)[number];
export const MENTAL_LOAD_LABELS: Record<MentalLoad, string> = {
  clear: "Clear and focused",
  scattered: "A little scattered, but manageable",
  heavy: "Somewhat heavy or busy",
  overwhelmed: "An enormous load, overwhelmed",
};

/** The same answers in a word, for where there is no room for the sentence. */
export const MENTAL_LOAD_WORDS: Record<MentalLoad, string> = {
  clear: "Clear",
  scattered: "Scattered",
  heavy: "Heavy",
  overwhelmed: "Overwhelmed",
};

/** "Overall, how was your day?", best first. */
export const MOODS = ["great", "good", "okay", "difficult", "rough"] as const;
export type Mood = (typeof MOODS)[number];
export const MOOD_LABELS: Record<Mood, string> = {
  great: "Great",
  good: "Good",
  okay: "Okay",
  difficult: "Difficult",
  rough: "Rough",
};

/** The longest answer to any question that takes a few sentences. */
export const MAX_ENTRY_CHARS = 2000;
export const MAX_GOALS = 3;
export const MAX_GOAL_CHARS = 200;
export const MAX_HABIT_NAME_CHARS = 100;
export const MAX_HABIT_DESCRIPTION_CHARS = 500;
/** Habits a person can be keeping at once, and in total with those set aside. */
export const MAX_ACTIVE_HABITS = 20;
export const MAX_HABITS = 100;

/** How many days of history are sent at a time. */
export const HISTORY_PAGE_DAYS = 14;
/** The stretches of days the Today page can draw. */
export const PROGRESS_RANGES = [7, 30] as const;
export type ProgressRange = (typeof PROGRESS_RANGES)[number];

export interface MorningCheckIn {
  mentalLoad: MentalLoad | null;
  goals: string[];
  note: string | null;
}

export interface EveningReflection {
  mood: Mood | null;
  wentWell: string | null;
  wasHard: string | null;
  intention: string | null;
}

export interface GratitudeEntry {
  content: string;
}

export interface Habit {
  id: string;
  name: string;
  description: string | null;
  /** The first day it counts for. */
  startedOn: string;
  /** The day it was set aside, or null while it is being kept. */
  archivedOn: string | null;
}

/** A habit as it stands on one day. */
export interface HabitOnDay {
  id: string;
  name: string;
  description: string | null;
  done: boolean;
}

/** Everything recorded for one day. */
export interface DayRecord {
  day: string;
  /** False once the day is too far back to fill in or change. It can still be deleted. */
  canChange: boolean;
  morning: MorningCheckIn | null;
  evening: EveningReflection | null;
  gratitude: GratitudeEntry | null;
  /** The habits being kept on that day, oldest first. */
  habits: HabitOnDay[];
  /** From the day before: whether it was closed, and what was meant for this one. */
  previous: { day: string; eveningDone: boolean; intention: string | null };
}

/** A past day in the history list. */
export interface PastDay {
  day: string;
  morning: MorningCheckIn | null;
  evening: EveningReflection | null;
  gratitude: GratitudeEntry | null;
  /** Names of the habits done that day. */
  habitsDone: string[];
}

export interface Streak {
  /** Days in a row up to today, or up to yesterday while today is still open. */
  current: number;
  longest: number;
}

export interface ProgressDay {
  day: string;
  /** A morning check-in or an evening reflection was written. */
  checkedIn: boolean;
  mentalLoad: MentalLoad | null;
  mood: Mood | null;
  gratitude: boolean;
  habitsDone: number;
  /** Habits being kept that day. Zero means there was nothing to do, not that nothing was done. */
  habitsKept: number;
}

export interface HabitProgress {
  id: string;
  name: string;
  streak: Streak;
  /** Within the stretch of days asked for. Today counts only once it is done. */
  doneDays: number;
  keptDays: number;
}

export interface Progress {
  /** Oldest first, ending today. Every day is present, recorded or not. */
  days: ProgressDay[];
  /** Days with a morning check-in or an evening reflection. */
  checkIns: Streak;
  habits: HabitProgress[];
}
