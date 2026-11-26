import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Profile } from "../../src/client/api.ts";
import {
  dayForWritingKey,
  dayKey,
  habitsKey,
  historyKey,
  progressKey,
} from "../../src/client/days.ts";
import { Evening, Gratitude, Morning } from "../../src/client/routes/entries.tsx";
import { Habits } from "../../src/client/routes/habits.tsx";
import { History } from "../../src/client/routes/history.tsx";
import { Day, Today } from "../../src/client/routes/today.tsx";
import type { DayRecord, Habit, PastDay, Progress } from "../../src/shared/checkins.ts";
import { addDays } from "../../src/shared/day.ts";

/*
 * Draws each check-in screen from data already in hand and reads the result as text.
 * Nothing is clicked and no server is called: this is what a person sees when a screen
 * opens. It exists so that a screen that cannot draw at all, or that draws the wrong
 * thing for the state it is in, fails a test.
 */

// The screens read the clock. It is held still here, at a time each test chooses.
const TODAY = "2026-11-26";
const at = (hour: number) => vi.setSystemTime(new Date(2026, 10, 26, hour, 30));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  at(10);
});
afterEach(() => vi.useRealTimers());

const YESTERDAY = addDays(TODAY, -1);
const LONG_AGO = addDays(TODAY, -30);

const EMPTY: DayRecord = {
  day: TODAY,
  canChange: true,
  morning: null,
  evening: null,
  gratitude: null,
  habits: [],
  previous: { day: YESTERDAY, eveningDone: false, intention: null },
};
const FULL: DayRecord = {
  ...EMPTY,
  morning: { mentalLoad: "heavy", goals: ["Drink a glass of water"], note: "Slept badly" },
  evening: { mood: "difficult", wentWell: null, wasHard: "A long meeting", intention: null },
  gratitude: { content: "A quiet morning" },
  habits: [
    { id: "h1", name: "Evening walk", description: null, done: true },
    { id: "h2", name: "Water", description: null, done: false },
  ],
  previous: { day: YESTERDAY, eveningDone: true, intention: "Leave on time" },
};
const WALK: Habit = {
  id: "h1",
  name: "Evening walk",
  description: "Clears my head",
  startedOn: YESTERDAY,
  archivedOn: null,
};
const OLD_HABIT: Habit = { ...WALK, id: "h3", name: "Journalling", archivedOn: YESTERDAY };

function week(overrides: Partial<Progress> = {}): Progress {
  return {
    days: Array.from({ length: 7 }, (_, i) => ({
      day: addDays(TODAY, i - 6),
      checkedIn: i >= 4,
      mentalLoad: i === 5 ? ("heavy" as const) : null,
      mood: i === 5 ? ("rough" as const) : null,
      gratitude: i === 6,
      habitsDone: i >= 5 ? 1 : 0,
      habitsKept: i >= 5 ? 2 : 0,
    })),
    checkIns: { current: 3, longest: 5 },
    habits: [
      {
        id: "h1",
        name: "Evening walk",
        streak: { current: 2, longest: 4 },
        doneDays: 2,
        keptDays: 2,
      },
    ],
    ...overrides,
  };
}

const PROFILE: Profile = {
  id: "user-1",
  email: "alex@example.com",
  emailVerified: true,
  displayName: null,
  timezone: "America/Toronto",
  region: "ON",
  onboarded: true,
};

/** What the screen at `path` shows, as plain text, given what has already been loaded. */
function draw(path: string, loaded: [readonly unknown[], unknown][] = []): string {
  return drawHtml(path, loaded)
    .replace(/<!--.*?-->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
}

const count = (text: string, part: string) => text.split(part).length - 1;

function drawHtml(path: string, loaded: [readonly unknown[], unknown][] = []): string {
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  // As if each had arrived from the server this instant: a form will not open on anything older.
  for (const [key, data] of loaded) {
    queryClient.setQueryData(key, data, { updatedAt: Date.now() + 1000 });
  }
  const page = (element: ReactNode) => element;
  const html = renderToString(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          {/* As the signed-in layout does: every page inside it can ask who is signed in. */}
          <Route element={<Outlet context={PROFILE} />}>
            <Route path="/" element={page(<Today />)} />
            <Route path="/day/:day" element={page(<Day />)} />
            <Route path="/day/:day/morning" element={page(<Morning />)} />
            <Route path="/day/:day/evening" element={page(<Evening />)} />
            <Route path="/day/:day/gratitude" element={page(<Gratitude />)} />
            <Route path="/habits" element={page(<Habits />)} />
            <Route path="/history" element={page(<History />)} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return html;
}

const HELPLINES = /call 911 .*call or text 9-8-8/;
const NOBODY_READS = "nobody reads your check-ins as you write them";

describe("every check-in screen", () => {
  const screens: [string, [readonly unknown[], unknown][]][] = [
    [
      "/",
      [
        [dayKey(TODAY), FULL],
        [progressKey(TODAY, 7), week()],
      ],
    ],
    [`/day/${YESTERDAY}`, [[dayKey(YESTERDAY), { ...FULL, day: YESTERDAY }]]],
    [`/day/${TODAY}/morning`, [[dayForWritingKey(TODAY), EMPTY]]],
    [`/day/${TODAY}/evening`, [[dayForWritingKey(TODAY), EMPTY]]],
    [`/day/${TODAY}/gratitude`, [[dayForWritingKey(TODAY), EMPTY]]],
    [
      "/habits",
      [
        [habitsKey, [WALK]],
        [progressKey(TODAY, 7), week()],
      ],
    ],
    [
      "/history",
      [[[...historyKey, TODAY], { pages: [{ days: [], nextBefore: null }], pageParams: [TODAY] }]],
    ],
  ];

  it("shows 911 and 9-8-8, and that nobody is reading along, once loaded", () => {
    for (const [path, loaded] of screens) {
      const shown = draw(path, loaded);
      expect(shown, path).toMatch(HELPLINES);
      expect(shown, path).toContain(NOBODY_READS);
    }
  });

  it("shows them while it is still loading too", () => {
    for (const [path] of screens) {
      const shown = draw(path, []);
      expect(shown, path).toContain("Loading");
      expect(shown, path).toMatch(HELPLINES);
    }
  });
});

describe("the Today page", () => {
  it("for a day with nothing in it says so for each part, and claims nothing is done", () => {
    const shown = draw("/", [
      [dayKey(TODAY), EMPTY],
      [
        progressKey(TODAY, 7),
        week({
          days: week().days.map((d) => ({
            ...d,
            checkedIn: false,
            mentalLoad: null,
            mood: null,
            gratitude: false,
            habitsDone: 0,
            habitsKept: 0,
          })),
          checkIns: { current: 0, longest: 0 },
          habits: [],
        }),
      ],
    ]);
    // Morning, gratitude and evening, and the streak that has not started.
    expect(count(shown, "Not yet")).toBe(4);
    expect(shown).toContain("No habits yet.");
    expect(shown).toContain("Next gentle step");
    expect(shown).not.toContain("You've done what there was to do today");
    expect(shown).toContain("0 of 7");
    expect(shown).toContain("Check in for a few days and the patterns will start to show here.");
  });

  it("shows what was recorded, each habit with its tick, and the last week", () => {
    const shown = draw("/", [
      [dayKey(TODAY), FULL],
      [progressKey(TODAY, 7), week()],
    ]);
    for (const expected of [
      "Somewhat heavy or busy",
      "Drink a glass of water",
      "Evening walk",
      "Water",
      "A quiet morning",
      "Difficult",
      "Check-in streak",
      "3 days",
      "Longest: 5 days",
      "3 of 7",
      "How clear your mind was",
      "How the day was",
      "Habits done",
      "Show these days as a table",
    ]) {
      expect(shown, expected).toContain(expected);
    }
    // What was hard is not put on the home page for anyone glancing at the screen.
    expect(shown).not.toContain("A long meeting");
  });

  it("draws only what the days say: no answer invented, no empty day shown as a missed one", () => {
    const loaded: [readonly unknown[], unknown][] = [
      [dayKey(TODAY), FULL],
      [progressKey(TODAY, 7), week()],
    ];
    const shown = draw("/", loaded);
    // One morning and one evening were answered in the week; five days had no habits.
    expect(count(shown, "Answered on 1 of 7 days.")).toBe(2);
    expect(count(shown, "No answer")).toBe(12);
    expect(count(shown, "Nothing to do")).toBe(5);
    expect(count(shown, "1 of 2 done")).toBe(2);
    expect(count(shown, "Not written")).toBe(6);
    // Today is still open: the one habit done counts, the one not yet done is not held against anyone.
    expect(shown).toContain("2 of 3 done over these days.");

    // One dot on each ladder, and a column only on the two days with habits to do.
    const html = drawHtml("/", loaded);
    expect(count(html, "rounded-full bg-mark")).toBe(2);
    expect(count(html, "rounded-t bg-mark")).toBe(2);
  });

  it("is not drawn as an empty day when the day has not loaded", () => {
    expect(draw("/")).not.toContain("Not yet");
  });
});

describe("the next step on the Today page, by the clock", () => {
  const today = (record: DayRecord) =>
    draw("/", [
      [dayKey(TODAY), record],
      [progressKey(TODAY, 7), week()],
    ]);
  const TITLES = [
    "Begin your day",
    "Close the day",
    "Close out yesterday",
    "Tend a small habit",
    "Notice something good",
    "Nothing pressing right now",
    "Nothing to do right now",
  ];
  const only = (shown: string, title: string) => {
    for (const each of TITLES) expect(shown.includes(each), each).toBe(each === title);
  };

  it("in the morning is the morning check-in", () => {
    at(8);
    only(today(EMPTY), "Begin your day");
  });

  it("in the evening is the reflection, even with the morning skipped and habits undone", () => {
    at(20);
    only(today({ ...FULL, morning: null, evening: null }), "Close the day");
  });

  it("in the afternoon is the habit still to do, then gratitude", () => {
    at(14);
    const afternoon = today({ ...FULL, evening: null });
    only(afternoon, "Tend a small habit");
    expect(afternoon).toContain("One habit is still to do today.");
    only(today({ ...EMPTY, morning: FULL.morning }), "Notice something good");
  });

  it("with everything else done says the reflection is still to come, and does not say the day is done", () => {
    at(14);
    const done = FULL.habits.map((habit) => ({ ...habit, done: true }));
    const shown = today({ ...FULL, habits: done, evening: null });
    only(shown, "Nothing pressing right now");
    expect(shown).toContain("Your evening reflection will be here later today.");
    expect(shown).not.toContain("You've done what there was to do today");
  });

  it("after midnight offers yesterday, and does not tell someone still up to begin the day", () => {
    at(1);
    const late = today(EMPTY);
    only(late, "Close out yesterday");
    expect(late).toContain("Open all of yesterday");
    only(
      today({ ...EMPTY, previous: { ...EMPTY.previous, eveningDone: true } }),
      "Nothing to do right now",
    );
  });
});

describe("an entry form", () => {
  it("opens empty, with no answer chosen for the person", () => {
    const morning = draw(`/day/${TODAY}/morning`, [[dayForWritingKey(TODAY), EMPTY]]);
    expect(morning).toContain("How clear is your mind right now?");
    expect(morning).toContain("Save check-in");
    expect(morning).not.toContain("Clear this answer");
    expect(morning).not.toContain("Delete this entry");

    const evening = draw(`/day/${TODAY}/evening`, [[dayForWritingKey(TODAY), EMPTY]]);
    expect(evening).toContain("Overall, how was your day?");
    expect(evening).not.toContain("Clear this answer");
    // Nothing about medication is asked.
    expect(evening).not.toMatch(/medication/i);
  });

  it("opens on what is stored, which can then be changed or deleted", () => {
    const morning = draw(`/day/${TODAY}/morning`, [[dayForWritingKey(TODAY), FULL]]);
    expect(morning).toContain("Slept badly");
    expect(morning).toContain("Clear this answer");
    expect(morning).toContain("Delete this entry");
    // What the evening before meant for this day.
    expect(morning).toContain("Leave on time");

    const evening = draw(`/day/${TODAY}/evening`, [[dayForWritingKey(TODAY), FULL]]);
    expect(evening).toContain("A long meeting");
    // What the morning set out to do.
    expect(evening).toContain("Drink a glass of water");
  });

  it("for a day too far back offers reading and deleting, and no form", () => {
    const closed = { ...FULL, day: LONG_AGO, canChange: false };
    const shown = draw(`/day/${LONG_AGO}/evening`, [[dayForWritingKey(LONG_AGO), closed]]);
    expect(shown).toContain("This day can't be filled in or changed");
    expect(shown).toContain("A long meeting");
    expect(shown).toContain("Delete this entry");
    expect(shown).not.toContain("Save reflection");

    const nothing = { ...EMPTY, day: LONG_AGO, canChange: false };
    const empty = draw(`/day/${LONG_AGO}/evening`, [[dayForWritingKey(LONG_AGO), nothing]]);
    expect(empty).not.toContain("Save reflection");
    expect(empty).not.toContain("Delete this entry");
  });

  it("shows the helplines from the start when it opens on worrying words of the person's own", () => {
    const stored = { ...FULL, evening: { ...FULL.evening, wasHard: "I want to kill myself" } };
    const reopened = draw(`/day/${TODAY}/evening`, [[dayForWritingKey(TODAY), stored]]);
    expect(reopened).toContain(
      "Nobody reads your check-ins as you write them, so if you may be in danger",
    );

    // And when the words are from another entry, shown back at the top of this one.
    const carried = {
      ...EMPTY,
      previous: { ...EMPTY.previous, intention: "I want to kill myself" },
    };
    const morning = draw(`/day/${TODAY}/morning`, [[dayForWritingKey(TODAY), carried]]);
    expect(morning).toContain(
      "Nobody reads your check-ins as you write them, so if you may be in danger",
    );

    // An ordinary entry opens without them.
    const ordinary = draw(`/day/${TODAY}/evening`, [[dayForWritingKey(TODAY), FULL]]);
    expect(ordinary).not.toContain("so if you may be in danger");
  });

  it("for an address that is not a day shows the not-found page", () => {
    expect(draw("/day/2026-02-30/morning")).not.toContain("Morning check-in");
  });
});

describe("a day too far back to change", () => {
  it("lets a tick be taken away, and nothing be added", () => {
    const closed: DayRecord = { ...FULL, day: LONG_AGO, canChange: false };
    const html = drawHtml(`/day/${LONG_AGO}`, [[dayKey(LONG_AGO), closed]]);
    // One habit was done that day and one was not: one tick to take away, no box to tick.
    expect(count(html, "Remove this tick")).toBe(1);
    expect(count(html, 'type="checkbox"')).toBe(2);
    expect(count(html, 'disabled=""')).toBe(2);
    expect(html).toContain("This day can no longer be filled in or changed.");
    // An open day has no such control: the tick box itself does it.
    const open = drawHtml(`/day/${YESTERDAY}`, [[dayKey(YESTERDAY), { ...FULL, day: YESTERDAY }]]);
    expect(open).not.toContain("Remove this tick");
  });
});

describe("the habits page", () => {
  it("lists what is kept with its streak, and what was set aside apart from it", () => {
    const shown = draw("/habits", [
      [habitsKey, [WALK, OLD_HABIT]],
      [progressKey(TODAY, 7), week()],
    ]);
    expect(shown).toContain("Evening walk");
    expect(shown).toContain("Clears my head");
    expect(shown).toContain("2 days in a row");
    expect(shown).toContain("longest 4 days");
    expect(shown).toContain("Set aside (1)");
    expect(shown).toContain("Journalling");
    expect(shown).toContain("Add a habit");
  });

  it("with none says how to start", () => {
    const shown = draw("/habits", [[habitsKey, []]]);
    expect(shown).toContain("No habits yet.");
  });
});

describe("earlier days", () => {
  const past: PastDay = {
    day: YESTERDAY,
    morning: FULL.morning,
    evening: FULL.evening,
    gratitude: FULL.gratitude,
    habitsDone: ["Evening walk"],
  };

  it("shows everything written on each day", () => {
    const shown = draw("/history", [
      [
        [...historyKey, TODAY],
        { pages: [{ days: [past], nextBefore: null }], pageParams: [TODAY] },
      ],
    ]);
    for (const expected of ["Slept badly", "A long meeting", "A quiet morning", "Evening walk"]) {
      expect(shown, expected).toContain(expected);
    }
    expect(shown).not.toContain("Show earlier days");
  });

  it("offers more when there is more, and says so when there is nothing", () => {
    const more = draw("/history", [
      [
        [...historyKey, TODAY],
        { pages: [{ days: [past], nextBefore: YESTERDAY }], pageParams: [TODAY] },
      ],
    ]);
    expect(more).toContain("Show earlier days");
    const none = draw("/history", [
      [[...historyKey, TODAY], { pages: [{ days: [], nextBefore: null }], pageParams: [TODAY] }],
    ]);
    expect(none).toContain("Nothing was recorded before today.");
  });
});
