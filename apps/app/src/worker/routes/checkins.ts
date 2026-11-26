import { zValidator } from "@hono/zod-validator";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  type DayRecord,
  MAX_ACTIVE_HABITS,
  MAX_ENTRY_CHARS,
  MAX_GOAL_CHARS,
  MAX_GOALS,
  MAX_HABIT_DESCRIPTION_CHARS,
  MAX_HABIT_NAME_CHARS,
  MAX_HABITS,
  MENTAL_LOADS,
  MOODS,
  PROGRESS_RANGES,
} from "../../shared/checkins.ts";
import { couldBeToday, DAYS_OPEN_FOR_CHANGES, dayStatus, isDay } from "../../shared/day.ts";
import { oneLine, storable } from "../../shared/text.ts";
import {
  createHabit,
  deleteEvening,
  deleteGratitude,
  deleteHabit,
  deleteMorning,
  type HabitLimit,
  listHabits,
  readDay,
  readHistory,
  readProgress,
  saveEvening,
  saveGratitude,
  saveMorning,
  tickHabit,
  untickHabit,
  updateHabit,
} from "../checkins/store.ts";
import type { AppEnv } from "../env.ts";
import { errorResponse } from "../errors.ts";
import { requireOnboarded } from "../middleware/require-onboarded.ts";

/*
 * Check-ins: the morning check-in, the evening reflection, gratitude and habits.
 *
 * Nothing written here is sent to an AI model, and nothing about it is logged. The
 * helplines for worrying words are shown by the screens themselves (see
 * `shared/checkin-support.ts`), so they do not depend on a save succeeding.
 *
 * The day in each address is the date on the person's device. The server checks only
 * that it is a real date and, for a change, that it is still open (`dayStatus`).
 */

const aDay = z.string().refine(isDay);
const dayParam = z.object({ day: aDay });
const habitParam = z.object({ id: z.uuid() });
const dayAndHabitParam = z.object({ day: aDay, id: z.uuid() });

/** An answer of a few sentences. Empty, or nothing but spaces, is no answer. */
const writing = z
  .string()
  .nullable()
  .transform((value) => {
    const text = value === null ? "" : storable(value).trim();
    return text === "" ? null : text;
  })
  .refine((text) => text === null || text.length <= MAX_ENTRY_CHARS);

const morningEntry = z.object({
  mentalLoad: z.enum(MENTAL_LOADS).nullable(),
  goals: z
    .array(z.string())
    // The screen has three boxes. Empty ones are dropped, so a few more than that is
    // not yet a mistake; far more is.
    .max(12)
    .transform((goals) => goals.map(oneLine).filter((goal) => goal !== ""))
    .refine(
      (goals) => goals.length <= MAX_GOALS && goals.every((goal) => goal.length <= MAX_GOAL_CHARS),
    ),
  note: writing,
});

const eveningEntry = z.object({
  mood: z.enum(MOODS).nullable(),
  wentWell: writing,
  wasHard: writing,
  intention: writing,
});

const gratitudeEntry = z.object({ content: writing });

const habitName = z.string().transform(oneLine).pipe(z.string().min(1).max(MAX_HABIT_NAME_CHARS));
const habitDescription = z
  .string()
  .nullable()
  .transform((value) => {
    const text = value === null ? "" : oneLine(value);
    return text === "" ? null : text;
  })
  .refine((text) => text === null || text.length <= MAX_HABIT_DESCRIPTION_CHARS);
/** A date the device says is today. It must be one that could be today somewhere. */
const today = z.string().refine((day) => couldBeToday(day));

const newHabit = z.object({ name: habitName, description: habitDescription, startedOn: today });
const habitChanges = z
  .object({
    name: habitName,
    description: habitDescription,
    /** Set the habit aside from this day. */
    setAsideOn: today,
    /** Bring a habit that was set aside back, from this day. */
    bringBackOn: today,
  })
  .partial()
  .refine((changes) => Object.keys(changes).length > 0)
  .refine((changes) => changes.setAsideOn === undefined || changes.bringBackOn === undefined);

const historyQuery = z.object({ before: aDay });
const progressQuery = z.object({
  today,
  days: z.enum(PROGRESS_RANGES.map(String) as [string, ...string[]]),
});

const noSuchDay = (c: Context) => errorResponse(c, 404, "not_found", "That day doesn't exist.");
const noSuchHabit = (c: Context) => errorResponse(c, 404, "not_found", "That habit doesn't exist.");
const unreadable = (c: Context, message: string) =>
  errorResponse(c, 400, "invalid_request", message);
const nothingToSave = (c: Context) =>
  errorResponse(c, 400, "nothing_to_save", "There is nothing to save yet. Answer at least one.");

/**
 * True when a request was turned away because the date the device gave as today could
 * not be today anywhere. That is a device with the wrong date, not a mistake in what
 * the person typed, and they are told so.
 */
const TODAY_FIELDS = ["today", "startedOn", "setAsideOn", "bringBackOn"];
function wrongDate(c: Context, error: { issues: readonly { path: readonly PropertyKey[] }[] }) {
  if (!error.issues.some((issue) => TODAY_FIELDS.includes(String(issue.path[0])))) return null;
  return errorResponse(
    c,
    400,
    "not_today",
    "The date on this device doesn't look right, so that could not be done. Check its date and time, then try again.",
  );
}

const LONG_ANSWER = `Each answer can be up to ${MAX_ENTRY_CHARS.toLocaleString("en-CA")} characters.`;

/**
 * Far more than the longest entry the screens can send. Anything bigger is not read.
 * (The screens check each answer's length themselves, and run the word patterns, before
 * anything is sent.)
 */
const smallBody = bodyLimit({
  maxSize: 64 * 1024,
  onError: (c) => errorResponse(c, 413, "too_large", "That is too much to save at once."),
});

/** Turns away a change to a day that cannot be changed. Null when the day is open. */
function refuseUnlessOpen(c: Context, day: string) {
  const status = dayStatus(day);
  if (status === "not_started") {
    return errorResponse(c, 409, "day_not_started", "That day hasn't started yet.");
  }
  if (status === "closed") {
    return errorResponse(
      c,
      409,
      "day_closed",
      `A day can be filled in or changed for ${DAYS_OPEN_FOR_CHANGES} days. This one can still be read, and what is in it can be deleted.`,
    );
  }
  return null;
}

function habitLimit(c: Context, limit: HabitLimit) {
  return errorResponse(
    c,
    409,
    limit,
    limit === "too_many_kept"
      ? `You can keep up to ${MAX_ACTIVE_HABITS} habits at once. Set one aside to make room.`
      : `You can have up to ${MAX_HABITS} habits, counting those set aside. Delete one to make room.`,
  );
}

/** One day: everything recorded for it, and the three entries that can be written. */
export function dayRoutes(requireUser: MiddlewareHandler<AppEnv>) {
  const readableDay = zValidator("param", dayParam, (result, c) => {
    if (!result.success) return noSuchDay(c);
  });

  return (
    new Hono<AppEnv>()
      .use(requireUser, requireOnboarded, smallBody)

      .get("/:day", readableDay, async (c) => {
        const { day } = c.req.valid("param");
        const db = await c.var.db();
        const record: DayRecord = {
          ...(await readDay(db, c.var.user.id, day)),
          canChange: dayStatus(day) === "open",
        };
        return c.json({ record });
      })

      .put(
        "/:day/morning",
        readableDay,
        zValidator("json", morningEntry, (result, c) => {
          if (!result.success) {
            return unreadable(
              c,
              `Check your answers and try again. Up to ${MAX_GOALS} things to do, each up to ${MAX_GOAL_CHARS} characters. ${LONG_ANSWER}`,
            );
          }
        }),
        async (c) => {
          const { day } = c.req.valid("param");
          const entry = c.req.valid("json");
          const shut = refuseUnlessOpen(c, day);
          if (shut) return shut;
          if (entry.mentalLoad === null && entry.goals.length === 0 && entry.note === null) {
            return nothingToSave(c);
          }
          const db = await c.var.db();
          return c.json({ morning: await saveMorning(db, c.var.user.id, day, entry) });
        },
      )
      // Deleting is never refused for being too far back: what a person wrote is theirs
      // to remove at any time.
      .delete("/:day/morning", readableDay, async (c) => {
        const db = await c.var.db();
        await deleteMorning(db, c.var.user.id, c.req.valid("param").day);
        return c.json({ ok: true });
      })

      .put(
        "/:day/evening",
        readableDay,
        zValidator("json", eveningEntry, (result, c) => {
          if (!result.success)
            return unreadable(c, `Check your answers and try again. ${LONG_ANSWER}`);
        }),
        async (c) => {
          const { day } = c.req.valid("param");
          const entry = c.req.valid("json");
          const shut = refuseUnlessOpen(c, day);
          if (shut) return shut;
          if (
            entry.mood === null &&
            entry.wentWell === null &&
            entry.wasHard === null &&
            entry.intention === null
          ) {
            return nothingToSave(c);
          }
          const db = await c.var.db();
          return c.json({ evening: await saveEvening(db, c.var.user.id, day, entry) });
        },
      )
      .delete("/:day/evening", readableDay, async (c) => {
        const db = await c.var.db();
        await deleteEvening(db, c.var.user.id, c.req.valid("param").day);
        return c.json({ ok: true });
      })

      .put(
        "/:day/gratitude",
        readableDay,
        zValidator("json", gratitudeEntry, (result, c) => {
          if (!result.success)
            return unreadable(c, `Check what you wrote and try again. ${LONG_ANSWER}`);
        }),
        async (c) => {
          const { day } = c.req.valid("param");
          const { content } = c.req.valid("json");
          const shut = refuseUnlessOpen(c, day);
          if (shut) return shut;
          if (content === null) return nothingToSave(c);
          const db = await c.var.db();
          return c.json({ gratitude: await saveGratitude(db, c.var.user.id, day, { content }) });
        },
      )
      .delete("/:day/gratitude", readableDay, async (c) => {
        const db = await c.var.db();
        await deleteGratitude(db, c.var.user.id, c.req.valid("param").day);
        return c.json({ ok: true });
      })

      // Tick a habit for the day, and take the tick back.
      .put(
        "/:day/habits/:id",
        zValidator("param", dayAndHabitParam, (result, c) => {
          if (!result.success) return noSuchHabit(c);
        }),
        async (c) => {
          const { day, id } = c.req.valid("param");
          const shut = refuseUnlessOpen(c, day);
          if (shut) return shut;
          const db = await c.var.db();
          const outcome = await tickHabit(db, c.var.user.id, id, day);
          if (outcome === "not_found") return noSuchHabit(c);
          if (outcome === "not_kept") {
            return errorResponse(
              c,
              409,
              "habit_not_kept",
              "That habit wasn't being kept on that day, so it can't be ticked for it.",
            );
          }
          return c.json({ ok: true });
        },
      )
      .delete(
        "/:day/habits/:id",
        zValidator("param", dayAndHabitParam, (result, c) => {
          if (!result.success) return noSuchHabit(c);
        }),
        async (c) => {
          const { day, id } = c.req.valid("param");
          const shut = refuseUnlessOpen(c, day);
          if (shut) return shut;
          const db = await c.var.db();
          await untickHabit(db, c.var.user.id, id, day);
          return c.json({ ok: true });
        },
      )
  );
}

/** The habits themselves: adding, renaming, setting aside, bringing back, deleting. */
export function habitRoutes(requireUser: MiddlewareHandler<AppEnv>) {
  const HABIT_HELP = `A habit needs a name of up to ${MAX_HABIT_NAME_CHARS} characters. A note about it can be up to ${MAX_HABIT_DESCRIPTION_CHARS}.`;
  const thisHabit = zValidator("param", habitParam, (result, c) => {
    if (!result.success) return noSuchHabit(c);
  });

  return new Hono<AppEnv>()
    .use(requireUser, requireOnboarded, smallBody)

    .get("/", async (c) => {
      const db = await c.var.db();
      return c.json({ habits: await listHabits(db, c.var.user.id) });
    })

    .post(
      "/",
      zValidator("json", newHabit, (result, c) => {
        if (!result.success) return wrongDate(c, result.error) ?? unreadable(c, HABIT_HELP);
      }),
      async (c) => {
        const db = await c.var.db();
        const habit = await createHabit(db, c.var.user.id, c.req.valid("json"));
        if (typeof habit === "string") return habitLimit(c, habit);
        return c.json({ habit }, 201);
      },
    )

    .patch(
      "/:id",
      thisHabit,
      zValidator("json", habitChanges, (result, c) => {
        if (!result.success) return wrongDate(c, result.error) ?? unreadable(c, HABIT_HELP);
      }),
      async (c) => {
        const db = await c.var.db();
        const habit = await updateHabit(
          db,
          c.var.user.id,
          c.req.valid("param").id,
          c.req.valid("json"),
        );
        if (habit === null) return noSuchHabit(c);
        if (typeof habit === "string") return habitLimit(c, habit);
        return c.json({ habit });
      },
    )

    .delete("/:id", thisHabit, async (c) => {
      const db = await c.var.db();
      const removed = await deleteHabit(db, c.var.user.id, c.req.valid("param").id);
      if (!removed) return noSuchHabit(c);
      return c.json({ ok: true });
    });
}

/** Past days, a page at a time, newest first. */
export function historyRoutes(requireUser: MiddlewareHandler<AppEnv>) {
  return new Hono<AppEnv>().use(requireUser, requireOnboarded).get(
    "/",
    zValidator("query", historyQuery, (result, c) => {
      if (!result.success) return unreadable(c, "That request could not be read.");
    }),
    async (c) => {
      const db = await c.var.db();
      return c.json(await readHistory(db, c.var.user.id, c.req.valid("query").before));
    },
  );
}

/** Streaks, and the last week or month day by day. */
export function progressRoutes(requireUser: MiddlewareHandler<AppEnv>) {
  return new Hono<AppEnv>().use(requireUser, requireOnboarded).get(
    "/",
    zValidator("query", progressQuery, (result, c) => {
      if (!result.success) {
        return wrongDate(c, result.error) ?? unreadable(c, "That request could not be read.");
      }
    }),
    async (c) => {
      const query = c.req.valid("query");
      const db = await c.var.db();
      const range =
        PROGRESS_RANGES.find((days) => String(days) === query.days) ?? PROGRESS_RANGES[0];
      return c.json({ progress: await readProgress(db, c.var.user.id, query.today, range) });
    },
  );
}
