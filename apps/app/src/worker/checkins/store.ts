import {
  type Db,
  type EveningReflection as EveningRow,
  eveningReflections,
  type GratitudeEntry as GratitudeRow,
  gratitudeEntries,
  type Habit as HabitRow,
  habitChecks,
  habits,
  type MorningCheckIn as MorningRow,
  morningCheckIns,
  users,
} from "@kindred/db";
import { and, asc, eq, gt, gte, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import {
  type DayRecord,
  type EveningReflection,
  type GratitudeEntry,
  type Habit,
  type HabitOnDay,
  type HabitProgress,
  HISTORY_PAGE_DAYS,
  MAX_ACTIVE_HABITS,
  MAX_HABITS,
  type MentalLoad,
  type Mood,
  type MorningCheckIn,
  type PastDay,
  type Progress,
  type ProgressDay,
  type ProgressRange,
} from "../../shared/checkins.ts";
import { addDays } from "../../shared/day.ts";
import { type Run, streakOfRuns } from "../../shared/streaks.ts";

/*
 * Every query here takes the signed-in person's id and filters by it. A day or a habit
 * id from the request is never trusted on its own.
 *
 * Whether a day may be written at all is the routes' business (`dayStatus`); this file
 * only stores and reads.
 */

const toMorning = (row: MorningRow): MorningCheckIn => ({
  mentalLoad: row.mentalLoad as MentalLoad | null,
  goals: row.goals,
  note: row.note,
});

const toEvening = (row: EveningRow): EveningReflection => ({
  mood: row.mood as Mood | null,
  wentWell: row.wentWell,
  wasHard: row.wasHard,
  intention: row.intention,
});

const toGratitude = (row: GratitudeRow): GratitudeEntry => ({ content: row.content });

export const toHabit = (row: HabitRow): Habit => ({
  id: row.id,
  name: row.name,
  description: row.description,
  startedOn: row.startedOn,
  archivedOn: row.archivedOn,
});

/** True if the habit was being kept on `day`: started by then, and not yet set aside. */
function keptOn(habit: Pick<HabitRow, "startedOn" | "archivedOn">, day: string): boolean {
  return habit.startedOn <= day && (habit.archivedOn === null || habit.archivedOn > day);
}

/**
 * The habits that belong to a day: those being kept on it, and any that were ticked on
 * it (a habit ticked in the morning and set aside that evening still shows its tick).
 */
async function habitsOn(db: Db, userId: string, day: string): Promise<HabitOnDay[]> {
  const rows = await db
    .select({
      id: habits.id,
      name: habits.name,
      description: habits.description,
      checked: habitChecks.habitId,
    })
    .from(habits)
    .leftJoin(habitChecks, and(eq(habitChecks.habitId, habits.id), eq(habitChecks.day, day)))
    .where(
      and(
        eq(habits.userId, userId),
        or(
          and(
            lte(habits.startedOn, day),
            or(isNull(habits.archivedOn), gt(habits.archivedOn, day)),
          ),
          isNotNull(habitChecks.habitId),
        ),
      ),
    )
    // Ids are time-ordered: oldest habit first, and the order never shifts under a finger.
    .orderBy(asc(habits.id));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    done: row.checked !== null,
  }));
}

/** Everything recorded for one day, and what the day before left for it. */
export async function readDay(
  db: Db,
  userId: string,
  day: string,
): Promise<Omit<DayRecord, "canChange">> {
  const previousDay = addDays(day, -1);
  const [morning] = await db
    .select()
    .from(morningCheckIns)
    .where(and(eq(morningCheckIns.userId, userId), eq(morningCheckIns.day, day)));
  const evenings = await db
    .select()
    .from(eveningReflections)
    .where(
      and(
        eq(eveningReflections.userId, userId),
        inArray(eveningReflections.day, [day, previousDay]),
      ),
    );
  const [gratitude] = await db
    .select()
    .from(gratitudeEntries)
    .where(and(eq(gratitudeEntries.userId, userId), eq(gratitudeEntries.day, day)));

  const evening = evenings.find((row) => row.day === day);
  const before = evenings.find((row) => row.day === previousDay);
  return {
    day,
    morning: morning ? toMorning(morning) : null,
    evening: evening ? toEvening(evening) : null,
    gratitude: gratitude ? toGratitude(gratitude) : null,
    habits: await habitsOn(db, userId, day),
    previous: {
      day: previousDay,
      eveningDone: before !== undefined,
      intention: before?.intention ?? null,
    },
  };
}

/** Stores the morning check-in for a day, replacing the one already there if any. */
export async function saveMorning(
  db: Db,
  userId: string,
  day: string,
  entry: MorningCheckIn,
): Promise<MorningCheckIn> {
  const [row] = await db
    .insert(morningCheckIns)
    .values({ userId, day, ...entry })
    .onConflictDoUpdate({
      target: [morningCheckIns.userId, morningCheckIns.day],
      set: { ...entry, updatedAt: sql`now()` },
    })
    .returning();
  if (!row) throw new Error("Could not store the morning check-in");
  return toMorning(row);
}

export async function deleteMorning(db: Db, userId: string, day: string): Promise<void> {
  await db
    .delete(morningCheckIns)
    .where(and(eq(morningCheckIns.userId, userId), eq(morningCheckIns.day, day)));
}

/** Stores the evening reflection for a day, replacing the one already there if any. */
export async function saveEvening(
  db: Db,
  userId: string,
  day: string,
  entry: EveningReflection,
): Promise<EveningReflection> {
  const [row] = await db
    .insert(eveningReflections)
    .values({ userId, day, ...entry })
    .onConflictDoUpdate({
      target: [eveningReflections.userId, eveningReflections.day],
      set: { ...entry, updatedAt: sql`now()` },
    })
    .returning();
  if (!row) throw new Error("Could not store the evening reflection");
  return toEvening(row);
}

export async function deleteEvening(db: Db, userId: string, day: string): Promise<void> {
  await db
    .delete(eveningReflections)
    .where(and(eq(eveningReflections.userId, userId), eq(eveningReflections.day, day)));
}

/** Stores the gratitude entry for a day, replacing the one already there if any. */
export async function saveGratitude(
  db: Db,
  userId: string,
  day: string,
  entry: GratitudeEntry,
): Promise<GratitudeEntry> {
  const [row] = await db
    .insert(gratitudeEntries)
    .values({ userId, day, ...entry })
    .onConflictDoUpdate({
      target: [gratitudeEntries.userId, gratitudeEntries.day],
      set: { ...entry, updatedAt: sql`now()` },
    })
    .returning();
  if (!row) throw new Error("Could not store the gratitude entry");
  return toGratitude(row);
}

export async function deleteGratitude(db: Db, userId: string, day: string): Promise<void> {
  await db
    .delete(gratitudeEntries)
    .where(and(eq(gratitudeEntries.userId, userId), eq(gratitudeEntries.day, day)));
}

/** Every habit the person has, kept or set aside, oldest first. */
export async function listHabits(db: Db, userId: string): Promise<Habit[]> {
  const rows = await db
    .select()
    .from(habits)
    .where(eq(habits.userId, userId))
    .orderBy(asc(habits.id));
  return rows.map(toHabit);
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * How many habits the person has. Takes a lock on their own row first, so that two
 * requests at once cannot both count "one below the limit" and both add one.
 */
async function countHabits(tx: Tx, userId: string): Promise<{ total: number; kept: number }> {
  await tx.execute(sql`select 1 from ${users} where ${users.id} = ${userId} for update`);
  const rows = await tx
    .select({ archivedOn: habits.archivedOn })
    .from(habits)
    .where(eq(habits.userId, userId));
  return { total: rows.length, kept: rows.filter((row) => row.archivedOn === null).length };
}

/** Why a habit could not be added or brought back. */
export type HabitLimit = "too_many_kept" | "too_many";

export async function createHabit(
  db: Db,
  userId: string,
  input: { name: string; description: string | null; startedOn: string },
): Promise<Habit | HabitLimit> {
  return db.transaction(async (tx) => {
    const { total, kept } = await countHabits(tx, userId);
    if (total >= MAX_HABITS) return "too_many";
    if (kept >= MAX_ACTIVE_HABITS) return "too_many_kept";
    const [row] = await tx
      .insert(habits)
      .values({ userId, ...input })
      .returning();
    if (!row) throw new Error("Could not store the habit");
    return toHabit(row);
  });
}

/**
 * Renames a habit, changes its description, sets it aside (`setAsideOn`) or brings it
 * back (`bringBackOn`). Both are the date on the person's device. Returns null if the
 * habit is not this person's.
 *
 * Bringing a habit back on a later day than it was set aside moves its start to that
 * day, so that the days it was set aside are never counted as days it was due and not
 * done. Days it was ticked before then still count: a ticked day always does.
 */
export async function updateHabit(
  db: Db,
  userId: string,
  id: string,
  changes: {
    name?: string | undefined;
    description?: string | null | undefined;
    setAsideOn?: string | undefined;
    bringBackOn?: string | undefined;
  },
): Promise<Habit | HabitLimit | null> {
  return db.transaction(async (tx) => {
    // Counted first: it locks the person's row, which every change to their habits and
    // every tick takes first, so none of them can cross another.
    const { kept } = await countHabits(tx, userId);
    const [existing] = await tx
      .select()
      .from(habits)
      .where(and(eq(habits.id, id), eq(habits.userId, userId)));
    if (!existing) return null;

    let { startedOn, archivedOn } = existing;
    if (changes.bringBackOn !== undefined && archivedOn !== null) {
      if (kept >= MAX_ACTIVE_HABITS) return "too_many_kept";
      // On the day it was set aside, or (two devices a day apart) the day before: it
      // was never set aside for a whole day, so nothing was missed and the start stays.
      if (changes.bringBackOn > archivedOn) startedOn = changes.bringBackOn;
      archivedOn = null;
    } else if (changes.setAsideOn !== undefined && archivedOn === null) {
      // Never before it started, whatever date the device gave.
      const tooEarly = changes.setAsideOn < startedOn;
      archivedOn = tooEarly ? startedOn : changes.setAsideOn;
    }

    const [row] = await tx
      .update(habits)
      .set({
        ...(changes.name === undefined ? {} : { name: changes.name }),
        ...(changes.description === undefined ? {} : { description: changes.description }),
        startedOn,
        archivedOn,
        updatedAt: sql`now()`,
      })
      .where(and(eq(habits.id, id), eq(habits.userId, userId)))
      .returning();
    return row ? toHabit(row) : null;
  });
}

/** Removes a habit and every day it was ticked. False if it is not this person's. */
export async function deleteHabit(db: Db, userId: string, id: string): Promise<boolean> {
  const removed = await db
    .delete(habits)
    .where(and(eq(habits.id, id), eq(habits.userId, userId)))
    .returning({ id: habits.id });
  return removed.length > 0;
}

/**
 * Marks a habit done for a day. Doing it twice changes nothing.
 *
 * - "not_found": no such habit of this person's.
 * - "not_kept": the habit had not started by that day, or had been set aside.
 */
export async function tickHabit(
  db: Db,
  userId: string,
  id: string,
  day: string,
): Promise<"done" | "not_found" | "not_kept"> {
  return db.transaction(async (tx) => {
    // The person's row first, as every change to their habits does (`countHabits`):
    // taking the two locks in one order means a tick and a change cannot wait on each
    // other for ever. Many ticks can hold this lock at once.
    await tx.execute(sql`select 1 from ${users} where ${users.id} = ${userId} for key share`);
    // Held until the tick is stored, so the habit cannot be deleted from under it.
    const [habit] = await tx
      .select()
      .from(habits)
      .where(and(eq(habits.id, id), eq(habits.userId, userId)))
      .for("share");
    if (!habit) return "not_found";
    if (!keptOn(habit, day)) return "not_kept";
    await tx.insert(habitChecks).values({ habitId: id, userId, day }).onConflictDoNothing();
    return "done";
  });
}

/** Takes a tick back. Doing it twice, or for a day never ticked, changes nothing. */
export async function untickHabit(db: Db, userId: string, id: string, day: string): Promise<void> {
  await db
    .delete(habitChecks)
    .where(
      and(eq(habitChecks.habitId, id), eq(habitChecks.userId, userId), eq(habitChecks.day, day)),
    );
}

/**
 * The most recent days before `before` on which anything was recorded, newest first,
 * with everything recorded on each. `nextBefore` is where the next page starts, or
 * null when there is nothing older.
 */
export async function readHistory(
  db: Db,
  userId: string,
  before: string,
): Promise<{ days: PastDay[]; nextBefore: string | null }> {
  const found = await db.execute<{ day: string }>(sql`
    select "day"::text as "day" from (
      select "day" from ${morningCheckIns} where ${morningCheckIns.userId} = ${userId}
      union
      select "day" from ${eveningReflections} where ${eveningReflections.userId} = ${userId}
      union
      select "day" from ${gratitudeEntries} where ${gratitudeEntries.userId} = ${userId}
      union
      select "day" from ${habitChecks} where ${habitChecks.userId} = ${userId}
    ) as recorded
    where "day" < ${before}::date
    order by "day" desc
    limit ${HISTORY_PAGE_DAYS + 1}
  `);
  const page = found.rows.slice(0, HISTORY_PAGE_DAYS).map((row) => row.day);
  const oldest = page.at(-1);
  if (oldest === undefined) return { days: [], nextBefore: null };

  const mornings = await db
    .select()
    .from(morningCheckIns)
    .where(and(eq(morningCheckIns.userId, userId), inArray(morningCheckIns.day, page)));
  const evenings = await db
    .select()
    .from(eveningReflections)
    .where(and(eq(eveningReflections.userId, userId), inArray(eveningReflections.day, page)));
  const gratitudes = await db
    .select()
    .from(gratitudeEntries)
    .where(and(eq(gratitudeEntries.userId, userId), inArray(gratitudeEntries.day, page)));
  const ticks = await db
    .select({ day: habitChecks.day, name: habits.name })
    .from(habitChecks)
    .innerJoin(habits, eq(habits.id, habitChecks.habitId))
    .where(and(eq(habitChecks.userId, userId), inArray(habitChecks.day, page)))
    .orderBy(asc(habits.id));

  return {
    days: page.map((day) => {
      const morning = mornings.find((row) => row.day === day);
      const evening = evenings.find((row) => row.day === day);
      const gratitude = gratitudes.find((row) => row.day === day);
      return {
        day,
        morning: morning ? toMorning(morning) : null,
        evening: evening ? toEvening(evening) : null,
        gratitude: gratitude ? toGratitude(gratitude) : null,
        habitsDone: ticks.filter((tick) => tick.day === day).map((tick) => tick.name),
      };
    }),
    nextBefore: found.rows.length > HISTORY_PAGE_DAYS ? oldest : null,
  };
}

/**
 * The last `range` days ending on `today`, and the streaks as they stand on `today`.
 *
 * Streaks reach back over everything ever recorded, but the days themselves are not
 * read for that: the database hands back each unbroken run of days as one row (first
 * day and last), and the one function every streak in the app uses (`streakOfRuns`)
 * works from those. Day-by-day rows are read only for the range being drawn.
 */
export async function readProgress(
  db: Db,
  userId: string,
  today: string,
  range: ProgressRange,
): Promise<Progress> {
  const from = addDays(today, -(range - 1));

  // Numbering the days in order and taking that number away from each date gives the
  // same answer for every day of an unbroken run, and a different one for each run.
  const checkInRuns = await db.execute<Run>(sql`
    select min("day")::text as "from", max("day")::text as "to"
    from (
      select "day", "day" - (row_number() over (order by "day"))::int as "run"
      from (
        select "day" from ${morningCheckIns}
        where ${morningCheckIns.userId} = ${userId} and "day" <= ${today}::date
        union
        select "day" from ${eveningReflections}
        where ${eveningReflections.userId} = ${userId} and "day" <= ${today}::date
      ) as recorded
    ) as numbered
    group by "run"
  `);
  const habitRuns = await db.execute<Run & { habit: string }>(sql`
    select "habit_id"::text as "habit", min("day")::text as "from", max("day")::text as "to"
    from (
      select "habit_id", "day",
        "day" - (row_number() over (partition by "habit_id" order by "day"))::int as "run"
      from ${habitChecks}
      where ${habitChecks.userId} = ${userId} and "day" <= ${today}::date
    ) as numbered
    group by "habit_id", "run"
  `);

  const mornings = await db
    .select({ day: morningCheckIns.day, mentalLoad: morningCheckIns.mentalLoad })
    .from(morningCheckIns)
    .where(
      and(
        eq(morningCheckIns.userId, userId),
        gte(morningCheckIns.day, from),
        lte(morningCheckIns.day, today),
      ),
    );
  const evenings = await db
    .select({ day: eveningReflections.day, mood: eveningReflections.mood })
    .from(eveningReflections)
    .where(
      and(
        eq(eveningReflections.userId, userId),
        gte(eveningReflections.day, from),
        lte(eveningReflections.day, today),
      ),
    );
  const gratitudes = await db
    .select({ day: gratitudeEntries.day })
    .from(gratitudeEntries)
    .where(
      and(
        eq(gratitudeEntries.userId, userId),
        gte(gratitudeEntries.day, from),
        lte(gratitudeEntries.day, today),
      ),
    );
  const allHabits = await db
    .select()
    .from(habits)
    .where(eq(habits.userId, userId))
    .orderBy(asc(habits.id));
  const ticks = await db
    .select({ habitId: habitChecks.habitId, day: habitChecks.day })
    .from(habitChecks)
    .where(
      and(eq(habitChecks.userId, userId), gte(habitChecks.day, from), lte(habitChecks.day, today)),
    );

  const ticked = new Set(ticks.map((tick) => `${tick.habitId} ${tick.day}`));
  const doneOn = (habitId: string, day: string) => ticked.has(`${habitId} ${day}`);

  const days: ProgressDay[] = [];
  for (let day = from; day <= today; day = addDays(day, 1)) {
    days.push({
      day,
      checkedIn: mornings.some((row) => row.day === day) || evenings.some((row) => row.day === day),
      mentalLoad: (mornings.find((row) => row.day === day)?.mentalLoad ??
        null) as MentalLoad | null,
      mood: (evenings.find((row) => row.day === day)?.mood ?? null) as Mood | null,
      gratitude: gratitudes.some((row) => row.day === day),
      habitsDone: allHabits.filter((habit) => doneOn(habit.id, day)).length,
      habitsKept: allHabits.filter((habit) => keptOn(habit, day) || doneOn(habit.id, day)).length,
    });
  }

  const habitProgress: HabitProgress[] = allHabits
    .filter((habit) => habit.archivedOn === null)
    .map((habit) => {
      let doneDays = 0;
      let keptDays = 0;
      for (const { day } of days) {
        const done = doneOn(habit.id, day);
        if (done) doneDays++;
        // Today is still open: it counts once it is done, and not against the person before.
        if (done || (keptOn(habit, day) && day !== today)) keptDays++;
      }
      return {
        id: habit.id,
        name: habit.name,
        streak: streakOfRuns(
          habitRuns.rows.filter((run) => run.habit === habit.id),
          today,
        ),
        doneDays,
        keptDays,
      };
    });

  return { days, checkIns: streakOfRuns(checkInRuns.rows, today), habits: habitProgress };
}
