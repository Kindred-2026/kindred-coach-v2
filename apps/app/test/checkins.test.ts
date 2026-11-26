import {
  eveningReflections,
  gratitudeEntries,
  habitChecks,
  habits,
  morningCheckIns,
} from "@kindred/db";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type DayRecord,
  type Habit,
  HISTORY_PAGE_DAYS,
  MAX_ACTIVE_HABITS,
  MAX_ENTRY_CHARS,
  MAX_GOAL_CHARS,
  MAX_HABIT_NAME_CHARS,
  MAX_HABITS,
  type PastDay,
  type Progress,
} from "../src/shared/checkins.ts";
import { addDays, DAYS_OPEN_FOR_CHANGES } from "../src/shared/day.ts";
import { toHabit } from "../src/worker/checkins/store.ts";
import { type Browser, createHarness, type Harness } from "./harness.ts";

const ALEX = { sub: "auth0|alex", email: "alex@example.com", email_verified: true };
const SAM = { sub: "auth0|sam", email: "sam@example.com", email_verified: true };

/*
 * The server only checks that a day is possible somewhere on Earth, so the date in
 * UTC always passes as "today", and so does every day of the week before it.
 */
const TODAY = new Date().toISOString().slice(0, 10);
const YESTERDAY = addDays(TODAY, -1);
// Too far back to change, whatever the time zone.
const LONG_AGO = addDays(TODAY, -(DAYS_OPEN_FOR_CHANGES + 3));
// Not started anywhere yet.
const NOT_YET = addDays(TODAY, 3);

const MORNING = { mentalLoad: "scattered", goals: ["Drink a glass of water"], note: null };
const EVENING = { mood: "okay", wentWell: "Lunch outside", wasHard: null, intention: null };

// A string that appears nowhere else, to prove what a person wrote goes nowhere it should not.
const PRIVATE = "zebra-quartz-private-thought";

let h: Harness;
const logged: string[] = [];

beforeAll(async () => {
  h = await createHarness();
});
beforeEach(async () => {
  await h.reset();
  logged.length = 0;
  for (const level of ["info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => {
      logged.push(parts.map(String).join(" "));
    });
  }
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => h.close());

async function signedIn(identity = ALEX): Promise<Browser> {
  const browser = h.browser();
  await h.signIn(browser, identity);
  await h.agree(browser);
  return browser;
}

async function day(browser: Browser, which = TODAY): Promise<DayRecord> {
  const res = await browser.request(`/api/days/${which}`);
  expect(res.status).toBe(200);
  return ((await res.json()) as { record: DayRecord }).record;
}

async function errorCode(res: Response): Promise<string> {
  return ((await res.json()) as { error: { code: string } }).error.code;
}

async function addHabit(browser: Browser, name: string, startedOn = TODAY): Promise<Habit> {
  const res = await browser.send("POST", "/api/habits", { name, description: null, startedOn });
  expect(res.status).toBe(201);
  return ((await res.json()) as { habit: Habit }).habit;
}

/** A habit that began on an earlier day, written straight to the database as if added then. */
async function habitSince(startedOn: string, name: string): Promise<Habit> {
  const [row] = await h.db
    .insert(habits)
    .values({ userId: await userId(), name, startedOn })
    .returning();
  if (!row) throw new Error("expected a habit");
  return toHabit(row);
}

async function progress(browser: Browser, days = 7, today = TODAY): Promise<Progress> {
  const res = await browser.request(`/api/progress?today=${today}&days=${days}`);
  expect(res.status).toBe(200);
  return ((await res.json()) as { progress: Progress }).progress;
}

/** Puts rows straight into the database, for days too far back to write through the app. */
async function userId(identity = ALEX): Promise<string> {
  const found = await h.db.execute<{ id: string }>(
    sql`select id from users where auth0_sub = ${identity.sub}`,
  );
  const id = found.rows[0]?.id;
  if (id === undefined) throw new Error("No such user");
  return id;
}

describe("who can use the check-ins", () => {
  const READS = [
    `/api/days/${TODAY}`,
    "/api/habits",
    `/api/history?before=${TODAY}`,
    `/api/progress?today=${TODAY}&days=7`,
  ];
  const WRITES: [string, string, unknown][] = [
    ["PUT", `/api/days/${TODAY}/morning`, MORNING],
    ["DELETE", `/api/days/${TODAY}/morning`, undefined],
    ["PUT", `/api/days/${TODAY}/evening`, EVENING],
    ["DELETE", `/api/days/${TODAY}/evening`, undefined],
    ["PUT", `/api/days/${TODAY}/gratitude`, { content: "Tea" }],
    ["DELETE", `/api/days/${TODAY}/gratitude`, undefined],
    ["POST", "/api/habits", { name: "Walk", description: null, startedOn: TODAY }],
  ];

  it("nobody who is signed out", async () => {
    const browser = h.browser();
    for (const path of READS) expect((await browser.request(path)).status, path).toBe(401);
    for (const [method, path, body] of WRITES) {
      expect((await browser.send(method, path, body)).status, `${method} ${path}`).toBe(401);
    }
  });

  it("nobody who has not agreed to the terms, and nothing of theirs is stored", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    for (const path of READS) {
      const res = await browser.request(path);
      expect(res.status, path).toBe(403);
      expect(await errorCode(res)).toBe("agreement_required");
    }
    for (const [method, path, body] of WRITES) {
      expect((await browser.send(method, path, body)).status, `${method} ${path}`).toBe(403);
    }
    expect(await h.db.select().from(morningCheckIns)).toHaveLength(0);
    expect(await h.db.select().from(habits)).toHaveLength(0);
  });

  it("no page but our own can change anything", async () => {
    const browser = await signedIn();
    const res = await browser.request(`/api/days/${TODAY}/morning`, {
      method: "PUT",
      headers: { origin: "https://elsewhere.example", "content-type": "application/json" },
      body: JSON.stringify(MORNING),
    });
    expect(res.status).toBe(403);
    expect(await h.db.select().from(morningCheckIns)).toHaveLength(0);
  });
});

describe("a day", () => {
  it("starts with nothing in it", async () => {
    const browser = await signedIn();
    expect(await day(browser)).toEqual({
      day: TODAY,
      canChange: true,
      morning: null,
      evening: null,
      gratitude: null,
      habits: [],
      previous: { day: YESTERDAY, eveningDone: false, intention: null },
    });
  });

  it("must be a real date", async () => {
    const browser = await signedIn();
    // The last two are dates the database cannot hold: it has no year 0.
    for (const bad of [
      "today",
      "2026-02-30",
      "2026-13-01",
      "26-11-2026",
      "2026-1-5",
      "0000-06-15",
      "0001-01-01",
    ]) {
      expect((await browser.request(`/api/days/${bad}`)).status, bad).toBe(404);
      expect((await browser.send("PUT", `/api/days/${bad}/morning`, MORNING)).status, bad).toBe(
        404,
      );
    }
  });

  it("cannot be written before it has started anywhere", async () => {
    const browser = await signedIn();
    for (const [path, body] of [
      ["morning", MORNING],
      ["evening", EVENING],
      ["gratitude", { content: "Tea" }],
    ] as const) {
      const res = await browser.send("PUT", `/api/days/${NOT_YET}/${path}`, body);
      expect(res.status, path).toBe(409);
      expect(await errorCode(res)).toBe("day_not_started");
    }
    expect((await day(browser, NOT_YET)).canChange).toBe(false);
  });

  it("can be filled in for a week, and after that only read and deleted", async () => {
    const browser = await signedIn();
    const lastOpen = addDays(TODAY, -DAYS_OPEN_FOR_CHANGES);
    expect((await browser.send("PUT", `/api/days/${lastOpen}/evening`, EVENING)).status).toBe(200);
    expect((await day(browser, lastOpen)).canChange).toBe(true);

    // An entry from longer ago, as if written at the time.
    const id = await userId();
    await h.db.insert(morningCheckIns).values({ userId: id, day: LONG_AGO, note: "Old note" });
    await h.db.insert(eveningReflections).values({ userId: id, day: LONG_AGO, mood: "rough" });
    await h.db.insert(gratitudeEntries).values({ userId: id, day: LONG_AGO, content: "Old" });

    const old = await day(browser, LONG_AGO);
    expect(old.canChange).toBe(false);
    expect(old.evening?.mood).toBe("rough");

    for (const [path, body] of [
      ["morning", MORNING],
      ["evening", EVENING],
      ["gratitude", { content: "Tea" }],
    ] as const) {
      const res = await browser.send("PUT", `/api/days/${LONG_AGO}/${path}`, body);
      expect(res.status, path).toBe(409);
      expect(await errorCode(res)).toBe("day_closed");
    }
    expect((await day(browser, LONG_AGO)).evening?.mood).toBe("rough");

    // Deleting what was written is never refused.
    expect((await browser.send("DELETE", `/api/days/${LONG_AGO}/morning`)).status).toBe(200);
    expect((await browser.send("DELETE", `/api/days/${LONG_AGO}/evening`)).status).toBe(200);
    expect((await browser.send("DELETE", `/api/days/${LONG_AGO}/gratitude`)).status).toBe(200);
    const after = await day(browser, LONG_AGO);
    expect(after.morning).toBeNull();
    expect(after.evening).toBeNull();
    expect(after.gratitude).toBeNull();
  });
});

describe("the morning check-in", () => {
  it("is stored for its day and read back", async () => {
    const browser = await signedIn();
    const entry = {
      mentalLoad: "heavy",
      goals: ["Drink a glass of water", "Call the dentist"],
      note: "Slept badly.",
    };
    const res = await browser.send("PUT", `/api/days/${TODAY}/morning`, entry);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ morning: entry });
    expect((await day(browser)).morning).toEqual(entry);
    expect((await day(browser, YESTERDAY)).morning).toBeNull();
  });

  it("saved again for the same day changes the first and never sits beside it", async () => {
    const browser = await signedIn();
    await browser.send("PUT", `/api/days/${TODAY}/morning`, MORNING);
    const second = { mentalLoad: "clear", goals: [], note: "Better after coffee" };
    // Twice at once, as two tabs would.
    const results = await Promise.all([
      browser.send("PUT", `/api/days/${TODAY}/morning`, second),
      browser.send("PUT", `/api/days/${TODAY}/morning`, second),
    ]);
    expect(results.map((res) => res.status)).toEqual([200, 200]);
    expect(await h.db.select().from(morningCheckIns)).toHaveLength(1);
    expect((await day(browser)).morning).toEqual(second);
  });

  it("needs no answer in particular, but at least one", async () => {
    const browser = await signedIn();
    for (const entry of [
      { mentalLoad: "clear", goals: [], note: null },
      { mentalLoad: null, goals: ["One thing"], note: null },
      { mentalLoad: null, goals: [], note: "Only a note" },
    ]) {
      expect((await browser.send("PUT", `/api/days/${TODAY}/morning`, entry)).status).toBe(200);
      expect((await day(browser)).morning).toEqual(entry);
    }

    await browser.send("DELETE", `/api/days/${TODAY}/morning`);
    const empty = await browser.send("PUT", `/api/days/${TODAY}/morning`, {
      mentalLoad: null,
      goals: ["", "   "],
      note: "  \n ",
    });
    expect(empty.status).toBe(400);
    expect(await errorCode(empty)).toBe("nothing_to_save");
    expect(await h.db.select().from(morningCheckIns)).toHaveLength(0);
  });

  it("tidies what was typed: spaces, empty boxes, line breaks in a one-line answer", async () => {
    const browser = await signedIn();
    const nul = String.fromCharCode(0);
    await browser.send("PUT", `/api/days/${TODAY}/morning`, {
      mentalLoad: null,
      goals: ["  Stretch \n for five  minutes ", "", `Water${nul}`],
      note: `  Two lines\nkept as two.${nul}  `,
    });
    expect((await day(browser)).morning).toEqual({
      mentalLoad: null,
      goals: ["Stretch for five minutes", "Water"],
      note: "Two lines\nkept as two.",
    });
  });

  it("turns away answers that are not on the list, too many, or too long", async () => {
    const browser = await signedIn();
    const bad = [
      { mentalLoad: "enormous", goals: [], note: null },
      { mentalLoad: "A whole paragraph instead of a choice", goals: [], note: null },
      { mentalLoad: "clear", goals: ["1", "2", "3", "4"], note: null },
      { mentalLoad: "clear", goals: ["x".repeat(MAX_GOAL_CHARS + 1)], note: null },
      { mentalLoad: "clear", goals: [], note: "x".repeat(MAX_ENTRY_CHARS + 1) },
      { mentalLoad: "clear", goals: "Drink water", note: null },
      { mentalLoad: "clear", goals: [] },
      { goals: [], note: "No choice given at all" },
    ];
    for (const entry of bad) {
      const res = await browser.send("PUT", `/api/days/${TODAY}/morning`, entry);
      expect(res.status, JSON.stringify(entry).slice(0, 60)).toBe(400);
      expect(await errorCode(res)).toBe("invalid_request");
    }
    expect(await h.db.select().from(morningCheckIns)).toHaveLength(0);

    // Right at the limits is fine.
    const most = {
      mentalLoad: "overwhelmed",
      goals: ["x".repeat(MAX_GOAL_CHARS), "2", "3"],
      note: "x".repeat(MAX_ENTRY_CHARS),
    };
    expect((await browser.send("PUT", `/api/days/${TODAY}/morning`, most)).status).toBe(200);
  });

  it("can be deleted, and deleting twice is not an error", async () => {
    const browser = await signedIn();
    await browser.send("PUT", `/api/days/${TODAY}/morning`, MORNING);
    expect((await browser.send("DELETE", `/api/days/${TODAY}/morning`)).status).toBe(200);
    expect((await browser.send("DELETE", `/api/days/${TODAY}/morning`)).status).toBe(200);
    expect((await day(browser)).morning).toBeNull();
  });

  it("shows what last night's reflection meant for today", async () => {
    const browser = await signedIn();
    await browser.send("PUT", `/api/days/${YESTERDAY}/evening`, {
      ...EVENING,
      intention: "Leave on time",
    });
    expect((await day(browser)).previous).toEqual({
      day: YESTERDAY,
      eveningDone: true,
      intention: "Leave on time",
    });
    // And a reflection with no intention still counts as the day being closed.
    await browser.send("PUT", `/api/days/${YESTERDAY}/evening`, EVENING);
    expect((await day(browser)).previous).toEqual({
      day: YESTERDAY,
      eveningDone: true,
      intention: null,
    });
  });
});

describe("two first saves for the same day at the same moment", () => {
  it("both succeed and leave one entry, for each kind of entry", async () => {
    const browser = await signedIn();
    for (const [path, body, table] of [
      ["morning", MORNING, morningCheckIns],
      ["evening", EVENING, eveningReflections],
      ["gratitude", { content: "Tea" }, gratitudeEntries],
    ] as const) {
      const results = await Promise.all([
        browser.send("PUT", `/api/days/${TODAY}/${path}`, body),
        browser.send("PUT", `/api/days/${TODAY}/${path}`, body),
      ]);
      expect(
        results.map((res) => res.status),
        path,
      ).toEqual([200, 200]);
      expect(await h.db.select().from(table), path).toHaveLength(1);
    }
  });
});

describe("the evening reflection", () => {
  it("is stored for its day, changed by a second save, and deleted", async () => {
    const browser = await signedIn();
    const first = {
      mood: "difficult",
      wentWell: null,
      wasHard: "The meeting ran long.",
      intention: "Leave on time",
    };
    const res = await browser.send("PUT", `/api/days/${TODAY}/evening`, first);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ evening: first });

    const second = { ...first, mood: "okay", wentWell: "Dinner with a friend" };
    await browser.send("PUT", `/api/days/${TODAY}/evening`, second);
    expect(await h.db.select().from(eveningReflections)).toHaveLength(1);
    expect((await day(browser)).evening).toEqual(second);

    await browser.send("DELETE", `/api/days/${TODAY}/evening`);
    expect((await day(browser)).evening).toBeNull();
  });

  it("has no answer that must be given, and none that is filled in for the person", async () => {
    const browser = await signedIn();
    const onlyMood = { mood: "good", wentWell: null, wasHard: null, intention: null };
    await browser.send("PUT", `/api/days/${TODAY}/evening`, onlyMood);
    expect((await day(browser)).evening).toEqual(onlyMood);

    const noMood = { mood: null, wentWell: "A walk", wasHard: "  ", intention: "" };
    await browser.send("PUT", `/api/days/${TODAY}/evening`, noMood);
    expect((await day(browser)).evening).toEqual({
      mood: null,
      wentWell: "A walk",
      wasHard: null,
      intention: null,
    });

    const nothing = { mood: null, wentWell: " ", wasHard: null, intention: "" };
    const res = await browser.send("PUT", `/api/days/${YESTERDAY}/evening`, nothing);
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe("nothing_to_save");
  });

  it("turns away a mood that is not one of the five, and answers that are too long", async () => {
    const browser = await signedIn();
    for (const entry of [
      { ...EVENING, mood: "Great" },
      { ...EVENING, mood: "terrible" },
      { ...EVENING, mood: 3 },
      { ...EVENING, wasHard: "x".repeat(MAX_ENTRY_CHARS + 1) },
      { mood: "okay", wentWell: null, wasHard: null },
    ]) {
      const res = await browser.send("PUT", `/api/days/${TODAY}/evening`, entry);
      expect(res.status, JSON.stringify(entry).slice(0, 60)).toBe(400);
    }
    expect(await h.db.select().from(eveningReflections)).toHaveLength(0);
  });
});

describe("gratitude", () => {
  it("is one entry a day that can be rewritten and deleted", async () => {
    const browser = await signedIn();
    const res = await browser.send("PUT", `/api/days/${TODAY}/gratitude`, {
      content: "  A quiet morning.\nGood coffee.  ",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ gratitude: { content: "A quiet morning.\nGood coffee." } });

    await browser.send("PUT", `/api/days/${TODAY}/gratitude`, { content: "The neighbour's dog" });
    expect(await h.db.select().from(gratitudeEntries)).toHaveLength(1);
    expect((await day(browser)).gratitude).toEqual({ content: "The neighbour's dog" });

    await browser.send("DELETE", `/api/days/${TODAY}/gratitude`);
    expect((await day(browser)).gratitude).toBeNull();
  });

  it("needs something written, within the limit", async () => {
    const browser = await signedIn();
    for (const content of ["", "   ", null]) {
      const res = await browser.send("PUT", `/api/days/${TODAY}/gratitude`, { content });
      expect(res.status).toBe(400);
      expect(await errorCode(res)).toBe("nothing_to_save");
    }
    const long = await browser.send("PUT", `/api/days/${TODAY}/gratitude`, {
      content: "x".repeat(MAX_ENTRY_CHARS + 1),
    });
    expect(long.status).toBe(400);
    expect((await browser.send("PUT", `/api/days/${TODAY}/gratitude`, {})).status).toBe(400);
    expect(await h.db.select().from(gratitudeEntries)).toHaveLength(0);
  });
});

describe("a request far bigger than any entry", () => {
  it("is not read", async () => {
    const browser = await signedIn();
    const res = await browser.send("PUT", `/api/days/${TODAY}/gratitude`, {
      content: "x".repeat(70_000),
    });
    expect(res.status).toBe(413);
    expect(await errorCode(res)).toBe("too_large");
    expect(await h.db.select().from(gratitudeEntries)).toHaveLength(0);
  });
});

describe("habits", () => {
  it("are added, renamed, and listed oldest first", async () => {
    const browser = await signedIn();
    const walk = await addHabit(browser, "  Evening \n walk ");
    expect(walk).toMatchObject({
      name: "Evening walk",
      description: null,
      startedOn: TODAY,
      archivedOn: null,
    });
    const water = await addHabit(browser, "Water");

    const renamed = await browser.send("PATCH", `/api/habits/${walk.id}`, {
      name: "Walk after dinner",
      description: "Clears my head",
    });
    expect(renamed.status).toBe(200);

    const list = (await (await browser.request("/api/habits")).json()) as { habits: Habit[] };
    expect(list.habits.map((habit) => habit.name)).toEqual(["Walk after dinner", "Water"]);
    expect(list.habits[0]?.description).toBe("Clears my head");
    expect(list.habits[1]?.id).toBe(water.id);
  });

  it("need a name, and a start that could be today", async () => {
    const browser = await signedIn();
    for (const body of [
      { name: "", description: null, startedOn: TODAY },
      { name: "  \n ", description: null, startedOn: TODAY },
      { name: "x".repeat(MAX_HABIT_NAME_CHARS + 1), description: null, startedOn: TODAY },
      { name: "Walk", description: "x".repeat(501), startedOn: TODAY },
      { name: "Walk", description: null, startedOn: LONG_AGO },
      { name: "Walk", description: null, startedOn: NOT_YET },
      { name: "Walk", description: null, startedOn: "soon" },
      { name: "Walk", description: null },
    ]) {
      const res = await browser.send("POST", "/api/habits", body);
      expect(res.status, JSON.stringify(body).slice(0, 60)).toBe(400);
    }
    expect((await browser.send("PATCH", "/api/habits/not-an-id", { name: "x" })).status).toBe(404);
    const walk = await addHabit(browser, "Walk");
    expect((await browser.send("PATCH", `/api/habits/${walk.id}`, {})).status).toBe(400);
    expect((await browser.send("PATCH", `/api/habits/${walk.id}`, { name: " " })).status).toBe(400);
    expect(await h.db.select().from(habits)).toHaveLength(1);
  });

  it("are ticked for a day and unticked, and a second tick changes nothing", async () => {
    const browser = await signedIn();
    const walk = await addHabit(browser, "Walk");
    const water = await addHabit(browser, "Water");
    expect((await day(browser)).habits).toEqual([
      { id: walk.id, name: "Walk", description: null, done: false },
      { id: water.id, name: "Water", description: null, done: false },
    ]);

    const ticks = await Promise.all([
      browser.send("PUT", `/api/days/${TODAY}/habits/${walk.id}`),
      browser.send("PUT", `/api/days/${TODAY}/habits/${walk.id}`),
    ]);
    expect(ticks.map((res) => res.status)).toEqual([200, 200]);
    expect(await h.db.select().from(habitChecks)).toHaveLength(1);
    expect((await day(browser)).habits.map((habit) => habit.done)).toEqual([true, false]);

    expect((await browser.send("DELETE", `/api/days/${TODAY}/habits/${walk.id}`)).status).toBe(200);
    expect((await browser.send("DELETE", `/api/days/${TODAY}/habits/${walk.id}`)).status).toBe(200);
    expect((await day(browser)).habits.map((habit) => habit.done)).toEqual([false, false]);
  });

  it("cannot be ticked for a day before they started, a day not begun, or one long gone", async () => {
    const browser = await signedIn();
    const walk = await addHabit(browser, "Walk");

    const before = await browser.send("PUT", `/api/days/${YESTERDAY}/habits/${walk.id}`);
    expect(before.status).toBe(409);
    expect(await errorCode(before)).toBe("habit_not_kept");
    expect((await day(browser, YESTERDAY)).habits).toEqual([]);

    const future = await browser.send("PUT", `/api/days/${NOT_YET}/habits/${walk.id}`);
    expect(await errorCode(future)).toBe("day_not_started");
    const old = await browser.send("PUT", `/api/days/${LONG_AGO}/habits/${walk.id}`);
    expect(await errorCode(old)).toBe("day_closed");

    const unknown = await browser.send(
      "PUT",
      `/api/days/${TODAY}/habits/00000000-0000-7000-8000-000000000000`,
    );
    expect(unknown.status).toBe(404);
    expect(await h.db.select().from(habitChecks)).toHaveLength(0);
  });

  it("set aside keep their history, leave the day's list, and can be brought back", async () => {
    const browser = await signedIn();
    const walk = await habitSince(YESTERDAY, "Walk");
    await browser.send("PUT", `/api/days/${YESTERDAY}/habits/${walk.id}`);
    await browser.send("PUT", `/api/days/${TODAY}/habits/${walk.id}`);

    const aside = await browser.send("PATCH", `/api/habits/${walk.id}`, { setAsideOn: TODAY });
    expect(((await aside.json()) as { habit: Habit }).habit.archivedOn).toBe(TODAY);
    expect(await h.db.select().from(habitChecks)).toHaveLength(2);

    // Still shown where it was ticked, including on the day it was set aside.
    expect((await day(browser, YESTERDAY)).habits.map((habit) => habit.done)).toEqual([true]);
    expect((await day(browser)).habits.map((habit) => habit.done)).toEqual([true]);
    // Without a tick it is gone from that day, and cannot be ticked again.
    await browser.send("DELETE", `/api/days/${TODAY}/habits/${walk.id}`);
    expect((await day(browser)).habits).toEqual([]);
    const tick = await browser.send("PUT", `/api/days/${TODAY}/habits/${walk.id}`);
    expect(await errorCode(tick)).toBe("habit_not_kept");

    const back = await browser.send("PATCH", `/api/habits/${walk.id}`, { bringBackOn: TODAY });
    expect(((await back.json()) as { habit: Habit }).habit.archivedOn).toBeNull();
    expect((await day(browser)).habits.map((habit) => habit.name)).toEqual(["Walk"]);
  });

  it("brought back start again from that day, so the days set aside are not days missed", async () => {
    const browser = await signedIn();
    const start = addDays(TODAY, -6);
    const id = await userId();
    // Kept from six days ago, done on the first two days, set aside four days ago.
    const [row] = await h.db
      .insert(habits)
      .values({ userId: id, name: "Walk", startedOn: start, archivedOn: addDays(TODAY, -4) })
      .returning();
    if (!row) throw new Error("expected a habit");
    await h.db.insert(habitChecks).values([
      { habitId: row.id, userId: id, day: start },
      { habitId: row.id, userId: id, day: addDays(TODAY, -5) },
    ]);

    // While it is set aside: the days after it was set aside have nothing to do.
    let week = await progress(browser, 7);
    expect(week.days.map((d) => [d.habitsDone, d.habitsKept])).toEqual([
      [1, 1],
      [1, 1],
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ]);

    const back = await browser.send("PATCH", `/api/habits/${row.id}`, { bringBackOn: TODAY });
    expect(((await back.json()) as { habit: Habit }).habit).toMatchObject({
      startedOn: TODAY,
      archivedOn: null,
    });

    // Brought back: the same days still have nothing to do, and the ticks are still there.
    week = await progress(browser, 7);
    expect(week.days.map((d) => [d.habitsDone, d.habitsKept])).toEqual([
      [1, 1],
      [1, 1],
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 1],
    ]);
    expect(week.habits).toMatchObject([{ name: "Walk", doneDays: 2, keptDays: 2 }]);
    // A day it was set aside is not offered for ticking, and cannot be ticked.
    expect((await day(browser, YESTERDAY)).habits).toEqual([]);
    const tick = await browser.send("PUT", `/api/days/${YESTERDAY}/habits/${row.id}`);
    expect(await errorCode(tick)).toBe("habit_not_kept");

    // Set aside and brought back on the same day, nothing was missed: the start stays.
    await browser.send("PATCH", `/api/habits/${row.id}`, { setAsideOn: TODAY });
    const again = await browser.send("PATCH", `/api/habits/${row.id}`, { bringBackOn: TODAY });
    expect(((await again.json()) as { habit: Habit }).habit.startedOn).toBe(TODAY);
  });

  it("set aside still count for the earlier days they were being kept, done or not", async () => {
    const browser = await signedIn();
    const walk = await habitSince(addDays(TODAY, -2), "Walk");
    await browser.send("PUT", `/api/days/${YESTERDAY}/habits/${walk.id}`);
    await browser.send("PATCH", `/api/habits/${walk.id}`, { setAsideOn: TODAY });

    // Two days ago it was being kept and was not done: that is still what the day says.
    const week = await progress(browser, 7);
    expect(week.days.slice(-3).map((d) => [d.habitsDone, d.habitsKept])).toEqual([
      [0, 1],
      [1, 1],
      [0, 0],
    ]);
    expect((await day(browser, addDays(TODAY, -2))).habits).toEqual([
      { id: walk.id, name: "Walk", description: null, done: false },
    ]);
  });

  it("can be set aside or brought back only from a day that could be today, never before they started", async () => {
    const browser = await signedIn();
    const walk = await addHabit(browser, "Walk");
    for (const body of [
      { setAsideOn: LONG_AGO },
      { setAsideOn: NOT_YET },
      { bringBackOn: LONG_AGO },
      { setAsideOn: TODAY, bringBackOn: TODAY },
    ]) {
      const res = await browser.send("PATCH", `/api/habits/${walk.id}`, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(
      (await browser.send("PATCH", `/api/habits/${walk.id}`, { setAsideOn: "soon" })).status,
    ).toBe(400);

    // A device a day behind the one that added the habit: set aside from its start, not before it.
    const tomorrow = addDays(TODAY, 1);
    const later = await habitSince(tomorrow, "Stretch");
    const aside = await browser.send("PATCH", `/api/habits/${later.id}`, { setAsideOn: TODAY });
    expect(aside.status).toBe(200);
    expect(((await aside.json()) as { habit: Habit }).habit.archivedOn).toBe(tomorrow);
  });

  it("a device with the wrong date is told so, not told the name is wrong", async () => {
    const browser = await signedIn();
    const add = await browser.send("POST", "/api/habits", {
      name: "Walk",
      description: null,
      startedOn: LONG_AGO,
    });
    expect(add.status).toBe(400);
    expect(await errorCode(add)).toBe("not_today");
    const walk = await addHabit(browser, "Walk");
    const aside = await browser.send("PATCH", `/api/habits/${walk.id}`, { setAsideOn: NOT_YET });
    expect(await errorCode(aside)).toBe("not_today");
    const charts = await browser.request(`/api/progress?today=${LONG_AGO}&days=7`);
    expect(await errorCode(charts)).toBe("not_today");
    // A request that is wrong in some other way is still just unreadable.
    const noName = await browser.send("POST", "/api/habits", {
      name: "",
      description: null,
      startedOn: TODAY,
    });
    expect(await errorCode(noName)).toBe("invalid_request");
  });

  it("are limited in total as well, counting those set aside", async () => {
    const browser = await signedIn();
    const id = await userId();
    await h.db.insert(habits).values(
      Array.from({ length: MAX_HABITS }, (_, i) => ({
        userId: id,
        name: `Old habit ${i}`,
        startedOn: TODAY,
        archivedOn: TODAY,
      })),
    );
    const res = await browser.send("POST", "/api/habits", {
      name: "One more",
      description: null,
      startedOn: TODAY,
    });
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe("too_many");
  });

  it("a tick from long ago cannot be added, but can be taken away on its own", async () => {
    const browser = await signedIn();
    const walk = await habitSince(LONG_AGO, "Walk");
    await h.db
      .insert(habitChecks)
      .values({ habitId: walk.id, userId: await userId(), day: LONG_AGO });
    expect((await day(browser, LONG_AGO)).habits.map((habit) => habit.done)).toEqual([true]);

    const untick = await browser.send("DELETE", `/api/days/${LONG_AGO}/habits/${walk.id}`);
    expect(untick.status).toBe(200);
    expect(await h.db.select().from(habitChecks)).toHaveLength(0);
    // The habit itself, and every other day, is untouched; the old day cannot be ticked again.
    expect(await h.db.select().from(habits)).toHaveLength(1);
    const again = await browser.send("PUT", `/api/days/${LONG_AGO}/habits/${walk.id}`);
    expect(await errorCode(again)).toBe("day_closed");
  });

  it("deleted take their history with them", async () => {
    const browser = await signedIn();
    const walk = await addHabit(browser, "Walk");
    await browser.send("PUT", `/api/days/${TODAY}/habits/${walk.id}`);

    expect((await browser.send("DELETE", `/api/habits/${walk.id}`)).status).toBe(200);
    expect(await h.db.select().from(habits)).toHaveLength(0);
    expect(await h.db.select().from(habitChecks)).toHaveLength(0);
    expect((await browser.send("DELETE", `/api/habits/${walk.id}`)).status).toBe(404);
  });

  it("are limited in number, however fast they are added", async () => {
    const browser = await signedIn();
    const id = await userId();
    await h.db.insert(habits).values(
      Array.from({ length: MAX_ACTIVE_HABITS - 1 }, (_, i) => ({
        userId: id,
        name: `Habit ${i}`,
        startedOn: TODAY,
      })),
    );

    // One place left, and three requests for it at the same moment.
    const results = await Promise.all(
      ["a", "b", "c"].map((name) =>
        browser.send("POST", "/api/habits", { name, description: null, startedOn: TODAY }),
      ),
    );
    expect(results.map((res) => res.status).sort()).toEqual([201, 409, 409]);
    const refused = results.find((res) => res.status === 409);
    expect(refused && (await errorCode(refused))).toBe("too_many_kept");
    expect(await h.db.select().from(habits)).toHaveLength(MAX_ACTIVE_HABITS);

    // Setting one aside makes room; bringing it back when there is none is refused.
    const list = (await (await browser.request("/api/habits")).json()) as { habits: Habit[] };
    const first = list.habits[0];
    if (!first) throw new Error("expected a habit");
    await browser.send("PATCH", `/api/habits/${first.id}`, { setAsideOn: TODAY });
    await addHabit(browser, "One more");
    const back = await browser.send("PATCH", `/api/habits/${first.id}`, { bringBackOn: TODAY });
    expect(back.status).toBe(409);
    expect(await errorCode(back)).toBe("too_many_kept");
  });
});

describe("someone else's check-ins", () => {
  it("cannot be read, changed, ticked or deleted", async () => {
    const alex = await signedIn(ALEX);
    const sam = await signedIn(SAM);
    await alex.send("PUT", `/api/days/${TODAY}/morning`, MORNING);
    await alex.send("PUT", `/api/days/${TODAY}/evening`, EVENING);
    await alex.send("PUT", `/api/days/${TODAY}/gratitude`, { content: "Alex's own" });
    const walk = await addHabit(alex, "Alex's walk");
    await alex.send("PUT", `/api/days/${TODAY}/habits/${walk.id}`);

    // Sam sees an empty day, an empty list, an empty history and no streaks.
    expect(await day(sam)).toMatchObject({
      morning: null,
      evening: null,
      gratitude: null,
      habits: [],
    });
    expect(await (await sam.request("/api/habits")).json()).toEqual({ habits: [] });
    const history = await sam.request(`/api/history?before=${addDays(TODAY, 1)}`);
    expect(await history.json()).toEqual({ days: [], nextBefore: null });
    expect(await progress(sam)).toMatchObject({ checkIns: { current: 0, longest: 0 }, habits: [] });

    // Nor is any of it in Sam's download.
    const download = (await (await sam.request("/api/account/export")).json()) as Record<
      string,
      unknown[]
    >;
    for (const table of [
      "morning_check_ins",
      "evening_reflections",
      "gratitude_entries",
      "habits",
      "habit_checks",
    ]) {
      expect(download[table], table).toEqual([]);
    }

    // Sam's own deletes for the same day leave Alex's alone.
    await sam.send("DELETE", `/api/days/${TODAY}/morning`);
    await sam.send("DELETE", `/api/days/${TODAY}/evening`);
    await sam.send("DELETE", `/api/days/${TODAY}/gratitude`);
    expect(await day(alex)).toMatchObject({
      morning: MORNING,
      evening: EVENING,
      gratitude: { content: "Alex's own" },
    });

    // Once Sam has an entry of their own, Sam's history and charts hold that and nothing of Alex's.
    await sam.send("PUT", `/api/days/${TODAY}/morning`, {
      ...MORNING,
      mentalLoad: null,
      note: "Sam's",
    });
    const own = await sam.request(`/api/history?before=${addDays(TODAY, 1)}`);
    expect(await own.json()).toEqual({
      days: [
        {
          day: TODAY,
          morning: { ...MORNING, mentalLoad: null, note: "Sam's" },
          evening: null,
          gratitude: null,
          habitsDone: [],
        },
      ],
      nextBefore: null,
    });
    expect((await progress(sam)).days.at(-1)).toEqual({
      day: TODAY,
      checkedIn: true,
      mentalLoad: null,
      mood: null,
      gratitude: false,
      habitsDone: 0,
      habitsKept: 0,
    });
    expect(await day(alex)).toMatchObject({
      morning: MORNING,
      evening: EVENING,
      gratitude: { content: "Alex's own" },
    });

    // Alex's habit does not exist as far as Sam can tell.
    for (const [method, path, body] of [
      ["PATCH", `/api/habits/${walk.id}`, { name: "Mine now" }],
      ["DELETE", `/api/habits/${walk.id}`, undefined],
      ["PUT", `/api/days/${TODAY}/habits/${walk.id}`, undefined],
    ] as const) {
      expect((await sam.send(method, path, body)).status, `${method} ${path}`).toBe(404);
    }
    await sam.send("DELETE", `/api/days/${TODAY}/habits/${walk.id}`);
    expect((await day(alex)).habits).toEqual([
      { id: walk.id, name: "Alex's walk", description: null, done: true },
    ]);
  });
});

describe("past days", () => {
  it("lists the days with anything recorded, newest first, a page at a time", async () => {
    const browser = await signedIn();
    const id = await userId();
    // One entry a day going back well past a page, written straight to the database.
    const total = HISTORY_PAGE_DAYS + 3;
    await h.db.insert(gratitudeEntries).values(
      Array.from({ length: total }, (_, i) => ({
        userId: id,
        day: addDays(TODAY, -(i + 1) * 2),
        content: `Entry ${i}`,
      })),
    );

    const first = (await (
      await browser.request(`/api/history?before=${addDays(TODAY, 1)}`)
    ).json()) as { days: PastDay[]; nextBefore: string | null };
    expect(first.days).toHaveLength(HISTORY_PAGE_DAYS);
    expect(first.days[0]?.day).toBe(addDays(TODAY, -2));
    expect(first.days.map((d) => d.day)).toEqual(
      [...first.days.map((d) => d.day)].sort().reverse(),
    );
    expect(first.nextBefore).toBe(first.days.at(-1)?.day);

    const second = (await (
      await browser.request(`/api/history?before=${first.nextBefore}`)
    ).json()) as { days: PastDay[]; nextBefore: string | null };
    expect(second.days).toHaveLength(3);
    expect(second.nextBefore).toBeNull();
    expect(second.days.at(-1)?.gratitude).toEqual({ content: `Entry ${total - 1}` });
  });

  it("shows everything recorded on a day together, and leaves out later days", async () => {
    const browser = await signedIn();
    const walk = await habitSince(YESTERDAY, "Walk");
    await browser.send("PUT", `/api/days/${YESTERDAY}/morning`, MORNING);
    await browser.send("PUT", `/api/days/${YESTERDAY}/evening`, EVENING);
    await browser.send("PUT", `/api/days/${YESTERDAY}/habits/${walk.id}`);
    await browser.send("PUT", `/api/days/${TODAY}/gratitude`, { content: "Today's" });

    const res = await browser.request(`/api/history?before=${TODAY}`);
    expect(await res.json()).toEqual({
      days: [
        {
          day: YESTERDAY,
          morning: MORNING,
          evening: EVENING,
          gratitude: null,
          habitsDone: ["Walk"],
        },
      ],
      nextBefore: null,
    });
    expect((await browser.request("/api/history")).status).toBe(400);
    expect((await browser.request("/api/history?before=soon")).status).toBe(400);
    expect((await browser.request("/api/history?before=0000-06-15")).status).toBe(400);
  });
});

describe("streaks and the days behind them", () => {
  it("counts days with a morning check-in or an evening reflection, and does not break before today is done", async () => {
    const browser = await signedIn();
    // Yesterday and the two days before: a run of three, with today still open.
    await browser.send("PUT", `/api/days/${addDays(TODAY, -3)}/morning`, MORNING);
    await browser.send("PUT", `/api/days/${addDays(TODAY, -2)}/evening`, EVENING);
    await browser.send("PUT", `/api/days/${YESTERDAY}/morning`, MORNING);
    await browser.send("PUT", `/api/days/${YESTERDAY}/evening`, EVENING);
    // An older run of two, with a gap after it.
    await browser.send("PUT", `/api/days/${addDays(TODAY, -6)}/morning`, MORNING);
    await browser.send("PUT", `/api/days/${addDays(TODAY, -5)}/morning`, MORNING);
    // Gratitude alone is not a check-in.
    await browser.send("PUT", `/api/days/${addDays(TODAY, -4)}/gratitude`, { content: "Tea" });

    expect((await progress(browser)).checkIns).toEqual({ current: 3, longest: 3 });

    await browser.send("PUT", `/api/days/${TODAY}/morning`, MORNING);
    expect((await progress(browser)).checkIns).toEqual({ current: 4, longest: 4 });

    // Deleting a day in the middle breaks it there.
    await browser.send("DELETE", `/api/days/${addDays(TODAY, -2)}/evening`);
    expect((await progress(browser)).checkIns).toEqual({ current: 2, longest: 2 });
  });

  it("reaches further back than the days it draws", async () => {
    const browser = await signedIn();
    const id = await userId();
    await h.db.insert(morningCheckIns).values(
      Array.from({ length: 40 }, (_, i) => ({
        userId: id,
        day: addDays(TODAY, -i),
        mentalLoad: "clear",
      })),
    );
    const week = await progress(browser, 7);
    expect(week.checkIns).toEqual({ current: 40, longest: 40 });
    expect(week.days).toHaveLength(7);
  });

  it("draws every day of the range, oldest first, with what was answered and nothing invented", async () => {
    const browser = await signedIn();
    await browser.send("PUT", `/api/days/${YESTERDAY}/morning`, {
      ...MORNING,
      mentalLoad: "heavy",
    });
    await browser.send("PUT", `/api/days/${YESTERDAY}/evening`, { ...EVENING, mood: "rough" });
    // A check-in with no choice made leaves the choice empty: it is not filled in.
    await browser.send("PUT", `/api/days/${TODAY}/morning`, {
      mentalLoad: null,
      goals: ["One thing"],
      note: null,
    });
    await browser.send("PUT", `/api/days/${TODAY}/gratitude`, { content: "Tea" });

    const week = await progress(browser, 7);
    expect(week.days.map((d) => d.day)).toEqual(
      Array.from({ length: 7 }, (_, i) => addDays(TODAY, i - 6)),
    );
    expect(week.days.at(-2)).toEqual({
      day: YESTERDAY,
      checkedIn: true,
      mentalLoad: "heavy",
      mood: "rough",
      gratitude: false,
      habitsDone: 0,
      habitsKept: 0,
    });
    expect(week.days.at(-1)).toMatchObject({
      checkedIn: true,
      mentalLoad: null,
      mood: null,
      gratitude: true,
    });
    expect(week.days[0]).toMatchObject({
      checkedIn: false,
      mentalLoad: null,
      mood: null,
      gratitude: false,
    });
    expect((await progress(browser, 30)).days).toHaveLength(30);
  });

  it("gives each habit its streak, and counts a day only while the habit was being kept", async () => {
    const browser = await signedIn();
    // Started three days ago. Done every day but today.
    const walk = await habitSince(addDays(TODAY, -3), "Walk");
    for (const back of [3, 2, 1]) {
      await browser.send("PUT", `/api/days/${addDays(TODAY, -back)}/habits/${walk.id}`);
    }
    const water = await addHabit(browser, "Water");

    let week = await progress(browser, 7);
    expect(week.habits).toEqual([
      // Today is still open, so it is not held against the person yet.
      { id: walk.id, name: "Walk", streak: { current: 3, longest: 3 }, doneDays: 3, keptDays: 3 },
      { id: water.id, name: "Water", streak: { current: 0, longest: 0 }, doneDays: 0, keptDays: 0 },
    ]);
    // Before the first habit started there was nothing to do: zero kept, not zero done.
    expect(week.days.map((d) => [d.habitsDone, d.habitsKept])).toEqual([
      [0, 0],
      [0, 0],
      [0, 0],
      [1, 1],
      [1, 1],
      [1, 1],
      [0, 2],
    ]);

    await browser.send("PUT", `/api/days/${TODAY}/habits/${walk.id}`);
    week = await progress(browser, 7);
    expect(week.habits[0]).toMatchObject({
      streak: { current: 4, longest: 4 },
      doneDays: 4,
      keptDays: 4,
    });

    // Set aside: gone from the list of streaks, but the days it was done still show.
    await browser.send("PATCH", `/api/habits/${walk.id}`, { setAsideOn: TODAY });
    week = await progress(browser, 7);
    expect(week.habits.map((habit) => habit.name)).toEqual(["Water"]);
    expect(week.days.at(-1)).toMatchObject({ habitsDone: 1, habitsKept: 2 });
    expect(week.days.at(-2)).toMatchObject({ habitsDone: 1, habitsKept: 1 });
  });

  it("keeps each habit's streak apart from the others'", async () => {
    const browser = await signedIn();
    const walk = await habitSince(addDays(TODAY, -4), "Walk");
    const stretch = await habitSince(addDays(TODAY, -4), "Stretch");
    for (const back of [4, 3, 2, 1]) {
      await browser.send("PUT", `/api/days/${addDays(TODAY, -back)}/habits/${walk.id}`);
    }
    // The other habit on some of the same days, with a gap, and done today.
    for (const back of [4, 3, 1, 0]) {
      await browser.send("PUT", `/api/days/${addDays(TODAY, -back)}/habits/${stretch.id}`);
    }
    expect((await progress(browser, 7)).habits).toMatchObject([
      { name: "Walk", streak: { current: 4, longest: 4 }, doneDays: 4 },
      { name: "Stretch", streak: { current: 2, longest: 2 }, doneDays: 4 },
    ]);
  });

  it("needs a today that could be today, and a range it knows", async () => {
    const browser = await signedIn();
    for (const query of [
      `today=${LONG_AGO}&days=7`,
      `today=${NOT_YET}&days=7`,
      "today=now&days=7",
      `today=${TODAY}&days=365`,
      `today=${TODAY}`,
      "days=7",
    ]) {
      expect((await browser.request(`/api/progress?${query}`)).status, query).toBe(400);
    }
  });
});

describe("check-ins in the export and at deletion", () => {
  it("are all in the download, under the day they were written for", async () => {
    const browser = await signedIn();
    const walk = await addHabit(browser, "Walk");
    await browser.send("PUT", `/api/days/${TODAY}/morning`, MORNING);
    await browser.send("PUT", `/api/days/${TODAY}/evening`, EVENING);
    await browser.send("PUT", `/api/days/${TODAY}/gratitude`, { content: "Tea" });
    await browser.send("PUT", `/api/days/${TODAY}/habits/${walk.id}`);

    const data = (await (await browser.request("/api/account/export")).json()) as Record<
      string,
      Record<string, unknown>[]
    >;
    expect(data.morning_check_ins).toMatchObject([{ day: TODAY, ...MORNING }]);
    expect(data.evening_reflections).toMatchObject([{ day: TODAY, ...EVENING }]);
    expect(data.gratitude_entries).toMatchObject([{ day: TODAY, content: "Tea" }]);
    expect(data.habits).toMatchObject([{ id: walk.id, name: "Walk", startedOn: TODAY }]);
    expect(data.habit_checks).toMatchObject([{ habitId: walk.id, day: TODAY }]);
  });

  it("are all gone when the account is deleted", async () => {
    const browser = await signedIn();
    const walk = await addHabit(browser, "Walk");
    await browser.send("PUT", `/api/days/${TODAY}/morning`, MORNING);
    await browser.send("PUT", `/api/days/${TODAY}/evening`, EVENING);
    await browser.send("PUT", `/api/days/${TODAY}/gratitude`, { content: "Tea" });
    await browser.send("PUT", `/api/days/${TODAY}/habits/${walk.id}`);

    expect((await browser.send("DELETE", "/api/account")).status).toBe(200);
    for (const table of [
      morningCheckIns,
      eveningReflections,
      gratitudeEntries,
      habits,
      habitChecks,
    ]) {
      expect(await h.db.select().from(table)).toHaveLength(0);
    }
  });
});

describe("what the database itself refuses", () => {
  it("an answer that is not on the list, a fourth thing to do, an empty entry", async () => {
    const id = await signedIn().then(() => userId());
    const refused = async (insert: Promise<unknown>) => {
      await expect(insert).rejects.toThrow();
    };
    await refused(
      h.db.insert(morningCheckIns).values({ userId: id, day: TODAY, mentalLoad: "fine" }),
    );
    await refused(
      h.db.insert(morningCheckIns).values({ userId: id, day: TODAY, goals: ["1", "2", "3", "4"] }),
    );
    await refused(
      h.db.insert(eveningReflections).values({ userId: id, day: TODAY, mood: "Great" }),
    );
    await refused(
      h.db
        .insert(eveningReflections)
        .values({ userId: id, day: TODAY, wasHard: "x".repeat(MAX_ENTRY_CHARS + 1) }),
    );
    const long = "x".repeat(MAX_ENTRY_CHARS + 1);
    await refused(h.db.insert(morningCheckIns).values({ userId: id, day: TODAY, note: long }));
    await refused(
      h.db.insert(eveningReflections).values({ userId: id, day: TODAY, wentWell: long }),
    );
    await refused(
      h.db.insert(eveningReflections).values({ userId: id, day: TODAY, intention: long }),
    );
    await refused(h.db.insert(gratitudeEntries).values({ userId: id, day: TODAY, content: long }));
    await refused(
      h.db.insert(habits).values({ userId: id, name: "x".repeat(101), startedOn: TODAY }),
    );
    await refused(
      h.db
        .insert(habits)
        .values({ userId: id, name: "Walk", description: "x".repeat(501), startedOn: TODAY }),
    );
    await refused(h.db.insert(gratitudeEntries).values({ userId: id, day: TODAY, content: "" }));
    await refused(h.db.insert(habits).values({ userId: id, name: "", startedOn: TODAY }));
    // A tick filed under one person for a habit that is someone else's.
    const sam = await signedIn(SAM).then(() => userId(SAM));
    const [theirs] = await h.db
      .insert(habits)
      .values({ userId: sam, name: "Sam's", startedOn: TODAY })
      .returning();
    if (!theirs) throw new Error("expected a habit");
    await refused(h.db.insert(habitChecks).values({ habitId: theirs.id, userId: id, day: TODAY }));
    await h.db.insert(habitChecks).values({ habitId: theirs.id, userId: sam, day: TODAY });
    await refused(
      h.db
        .insert(habits)
        .values({ userId: id, name: "Walk", startedOn: TODAY, archivedOn: YESTERDAY }),
    );
  });
});

describe("what a person writes in a check-in", () => {
  it("is not sent to any AI model and is not logged, whatever is done with it", async () => {
    const browser = await signedIn();
    logged.length = 0;
    const walk = await addHabit(browser, `Walk ${PRIVATE}`);
    await browser.send("PATCH", `/api/habits/${walk.id}`, { description: PRIVATE });
    await browser.send("PUT", `/api/days/${TODAY}/habits/${walk.id}`);
    await browser.send("PUT", `/api/days/${TODAY}/morning`, { ...MORNING, note: PRIVATE });
    await browser.send("PUT", `/api/days/${TODAY}/evening`, { ...EVENING, wasHard: PRIVATE });
    await browser.send("PUT", `/api/days/${TODAY}/gratitude`, { content: PRIVATE });
    await day(browser);
    await progress(browser);
    await browser.request(`/api/history?before=${addDays(TODAY, 1)}`);
    await browser.send("DELETE", `/api/days/${TODAY}/morning`);
    await browser.send("DELETE", `/api/habits/${walk.id}`);

    // Not one log line for any of it, and no call to the model provider.
    expect(logged).toEqual([]);
    expect(h.anthropic.calls).toHaveLength(0);

    // The coach is not shown it either: a message sent afterwards carries none of it.
    await h.say(browser, "Hello");
    expect(h.anthropic.calls.length).toBeGreaterThan(0);
    expect(JSON.stringify(h.anthropic.calls.map((call) => call.body))).not.toContain(PRIVATE);
  });

  it("when a request fails, the log line names neither the day nor the habit", async () => {
    const browser = await signedIn();
    const walk = await addHabit(browser, "Walk");
    logged.length = 0;
    // The table is locked away for a moment, so the tick fails as a broken database would.
    await h.db.execute(sql`alter table habit_checks rename to habit_checks_away`);
    try {
      const res = await browser.send("PUT", `/api/days/${TODAY}/habits/${walk.id}`);
      expect(res.status).toBe(500);
    } finally {
      await h.db.execute(sql`alter table habit_checks_away rename to habit_checks`);
    }
    const line = logged.join("\n");
    expect(line).toContain('"path":"/api/days/:day/habits/:id"');
    expect(line).not.toContain(TODAY);
    expect(line).not.toContain(walk.id);
  });
});
