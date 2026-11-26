import { describe, expect, it } from "vitest";
import {
  addDays,
  couldBeToday,
  DAYS_OPEN_FOR_CHANGES,
  dayStatus,
  daysBetween,
  deviceDay,
  isDay,
} from "../src/shared/day.ts";
import { streakOf, streakOfRuns } from "../src/shared/streaks.ts";
import { oneLine, storable } from "../src/shared/text.ts";

describe("a calendar day", () => {
  it("is a real date written YYYY-MM-DD and nothing else", () => {
    for (const good of ["2026-11-26", "2024-02-29", "2026-01-01", "2026-12-31"]) {
      expect(isDay(good), good).toBe(true);
    }
    for (const bad of [
      // Before anything could have been recorded; the database has no year 0 at all.
      "0000-06-15",
      "1899-12-31",
      "2026-02-30",
      "2025-02-29",
      "2026-13-01",
      "2026-00-10",
      "2026-11-31",
      "2026-1-5",
      "26-11-2026",
      "2026-11-26T00:00:00Z",
      " 2026-11-26",
      "today",
      "",
    ]) {
      expect(isDay(bad), bad).toBe(false);
    }
  });

  it("is counted on from across the ends of months and years, and clock changes", () => {
    expect(addDays("2026-11-30", 1)).toBe("2026-12-01");
    expect(addDays("2026-01-01", -1)).toBe("2025-12-31");
    expect(addDays("2024-02-28", 2)).toBe("2024-03-01");
    // The nights the clocks change in Canada are a day like any other.
    expect(addDays("2026-03-07", 1)).toBe("2026-03-08");
    expect(addDays("2026-03-08", 1)).toBe("2026-03-09");
    expect(addDays("2026-11-01", 1)).toBe("2026-11-02");
    expect(daysBetween("2026-03-07", "2026-03-09")).toBe(2);
    expect(daysBetween("2026-11-26", "2026-11-20")).toBe(-6);
  });

  it("in the evening in Canada is still today, though it is already tomorrow in UTC", () => {
    // The tests run on Toronto time (vitest.config.ts): 22:30 on the 26th there.
    const evening = new Date("2026-11-27T03:30:00Z");
    expect(evening.toISOString().slice(0, 10)).toBe("2026-11-27");
    expect(deviceDay(evening)).toBe("2026-11-26");
    // And the hour after the clocks go back is the same date as the hour before.
    expect(deviceDay(new Date("2026-11-01T05:30:00Z"))).toBe("2026-11-01");
    expect(deviceDay(new Date("2026-11-01T06:30:00Z"))).toBe("2026-11-01");
  });

  it("on a device is the date its own clock shows, not the date in UTC", () => {
    // Built from local parts, so this is 23:30 on the 26th wherever the test runs.
    expect(deviceDay(new Date(2026, 10, 26, 23, 30))).toBe("2026-11-26");
    expect(deviceDay(new Date(2026, 0, 5, 0, 5))).toBe("2026-01-05");
  });
});

describe("whether a day can be written", () => {
  // Noon UTC: the 26th everywhere from Hawaii to Tokyo, already the 27th in Kiribati.
  const noon = new Date("2026-11-26T12:00:00Z");

  it("allows any date it could be somewhere on Earth, and the week before", () => {
    expect(dayStatus("2026-11-26", noon)).toBe("open");
    expect(dayStatus("2026-11-27", noon)).toBe("open");
    expect(dayStatus("2026-11-28", noon)).toBe("not_started");
    expect(dayStatus(addDays("2026-11-26", -DAYS_OPEN_FOR_CHANGES), noon)).toBe("open");
    expect(dayStatus(addDays("2026-11-26", -DAYS_OPEN_FOR_CHANGES - 1), noon)).toBe("closed");
  });

  it("follows the furthest-ahead and furthest-behind clocks", () => {
    // 09:59 UTC is 23:59 on the same date in the furthest-ahead zone.
    expect(dayStatus("2026-11-27", new Date("2026-11-26T09:59:00Z"))).toBe("not_started");
    expect(dayStatus("2026-11-27", new Date("2026-11-26T10:00:00Z"))).toBe("open");
    // 11:59 UTC is 23:59 the day before in the furthest-behind zone.
    expect(couldBeToday("2026-11-25", new Date("2026-11-26T11:59:00Z"))).toBe(true);
    expect(couldBeToday("2026-11-25", new Date("2026-11-26T12:00:00Z"))).toBe(false);
  });

  it("takes only a date that could be today as today", () => {
    expect(couldBeToday("2026-11-26", noon)).toBe(true);
    expect(couldBeToday("2026-11-27", noon)).toBe(true);
    expect(couldBeToday("2026-11-25", noon)).toBe(false);
    expect(couldBeToday("2026-11-28", noon)).toBe(false);
    expect(couldBeToday("soon", noon)).toBe(false);
  });
});

describe("a streak", () => {
  const today = "2026-11-26";
  const back = (...daysAgo: number[]) => daysAgo.map((n) => addDays(today, -n));

  it("is nothing when nothing was done", () => {
    expect(streakOf([], today)).toEqual({ current: 0, longest: 0 });
  });

  it("runs up to today when today is done", () => {
    expect(streakOf(back(0, 1, 2), today)).toEqual({ current: 3, longest: 3 });
  });

  it("is not lost in the morning: it runs up to yesterday while today is open", () => {
    expect(streakOf(back(1, 2, 3), today)).toEqual({ current: 3, longest: 3 });
  });

  it("is over once a whole day has been missed, and the best run is remembered", () => {
    expect(streakOf(back(2, 3, 4, 5), today)).toEqual({ current: 0, longest: 4 });
    expect(streakOf(back(0, 2, 3, 4), today)).toEqual({ current: 1, longest: 3 });
  });

  it("has no upper limit and does not care about order or repeats", () => {
    const year = Array.from({ length: 400 }, (_, i) => addDays(today, -i));
    expect(streakOf([...year].reverse(), today)).toEqual({ current: 400, longest: 400 });
    expect(streakOf([today, today, addDays(today, -1)], today)).toEqual({ current: 2, longest: 2 });
  });

  it("is the same worked out from whole runs of days as from the days themselves", () => {
    const runs = [
      { from: addDays(today, -9), to: addDays(today, -6) },
      { from: addDays(today, -2), to: addDays(today, -1) },
    ];
    expect(streakOfRuns(runs, today)).toEqual({ current: 2, longest: 4 });
    expect(streakOf(back(9, 8, 7, 6, 2, 1), today)).toEqual({ current: 2, longest: 4 });
    // A run that reaches past today counts only up to today.
    expect(streakOfRuns([{ from: addDays(today, -1), to: addDays(today, 3) }], today)).toEqual({
      current: 2,
      longest: 2,
    });
    expect(streakOfRuns([{ from: addDays(today, 1), to: addDays(today, 3) }], today)).toEqual({
      current: 0,
      longest: 0,
    });
  });

  it("ignores days after today", () => {
    expect(streakOf([addDays(today, 1), addDays(today, 2)], today)).toEqual({
      current: 0,
      longest: 0,
    });
  });
});

describe("tidying what was typed", () => {
  const nul = String.fromCharCode(0);
  const half = String.fromCharCode(0xd83d);
  const replacement = String.fromCharCode(0xfffd);

  it("drops what cannot be stored or sent on, and leaves everything else", () => {
    expect(storable(`a${nul}b`)).toBe("ab");
    expect(storable(`a${half}b`)).toBe(`a${replacement}b`);
    const whole = String.fromCodePoint(0x1f600);
    expect(storable(`Two\nlines ${whole}`)).toBe(`Two\nlines ${whole}`);
  });

  it("makes a one-line answer one line", () => {
    expect(oneLine("  Evening \n\t walk  ")).toBe("Evening walk");
    expect(oneLine(`Water${nul}`)).toBe("Water");
    expect(oneLine(" \n ")).toBe("");
  });
});
