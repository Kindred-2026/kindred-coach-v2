import { describe, expect, it } from "vitest";
import {
  dayAskedFor,
  instantOf,
  isClockTime,
  isTimeZone,
  nextOccurrence,
  wallTime,
} from "../src/shared/zone-time.ts";

const utc = (text: string) => new Date(`${text}Z`);

describe("a clock time", () => {
  it("is written HH:MM on a 24-hour clock", () => {
    for (const good of ["00:00", "08:00", "12:30", "23:59"]) {
      expect(isClockTime(good), good).toBe(true);
    }
    for (const bad of ["24:00", "8:00", "08:60", "08:00:00", "0800", "", " 08:00", "ab:cd"]) {
      expect(isClockTime(bad), bad).toBe(false);
    }
  });
});

describe("a time zone", () => {
  it("is a name the runtime knows", () => {
    for (const good of ["America/Toronto", "America/St_Johns", "America/Regina", "UTC"]) {
      expect(isTimeZone(good), good).toBe(true);
    }
    for (const bad of ["", "Toronto", "America/Nowhere", "08:00"]) {
      expect(isTimeZone(bad), bad).toBe(false);
    }
  });
});

describe("the wall clock in a zone", () => {
  it("reads the local day and time, whatever zone the machine itself is in", () => {
    // 02:30 UTC on the 27th is still the evening of the 26th across Canada.
    const at = utc("2026-11-27T02:30:00");
    expect(wallTime(at, "America/Toronto")).toEqual({ day: "2026-11-26", time: "21:30" });
    expect(wallTime(at, "America/Chicago")).toEqual({ day: "2026-11-26", time: "20:30" });
    expect(wallTime(at, "America/St_Johns")).toEqual({ day: "2026-11-26", time: "23:00" });
    expect(wallTime(at, "Pacific/Auckland")).toEqual({ day: "2026-11-27", time: "15:30" });
  });

  it("writes midnight as 00:00, not 24:00", () => {
    expect(wallTime(utc("2026-11-27T05:00:00"), "America/Toronto")).toEqual({
      day: "2026-11-27",
      time: "00:00",
    });
  });
});

describe("the moment a clock time happens", () => {
  it("follows the zone through winter and summer", () => {
    expect(instantOf("2026-11-27", "08:00", "America/Toronto")).toEqual(utc("2026-11-27T13:00:00"));
    expect(instantOf("2026-07-01", "08:00", "America/Toronto")).toEqual(utc("2026-07-01T12:00:00"));
    // Newfoundland is half an hour off the hour; Saskatchewan never changes its clocks.
    expect(instantOf("2026-11-27", "08:00", "America/St_Johns")).toEqual(
      utc("2026-11-27T11:30:00"),
    );
    expect(instantOf("2026-07-01", "08:00", "America/Regina")).toEqual(utc("2026-07-01T14:00:00"));
    expect(instantOf("2026-12-01", "08:00", "America/Regina")).toEqual(utc("2026-12-01T14:00:00"));
  });

  it("is right on the days the clocks change, before and after the change", () => {
    // Clocks go forward at 02:00 on 14 March 2027 in Toronto.
    expect(instantOf("2027-03-14", "01:30", "America/Toronto")).toEqual(utc("2027-03-14T06:30:00"));
    expect(instantOf("2027-03-14", "08:00", "America/Toronto")).toEqual(utc("2027-03-14T12:00:00"));
    expect(instantOf("2027-03-13", "23:00", "America/Toronto")).toEqual(utc("2027-03-14T04:00:00"));
    // Clocks went back at 02:00 on 1 November 2026.
    expect(instantOf("2026-11-01", "00:30", "America/Toronto")).toEqual(utc("2026-11-01T04:30:00"));
    expect(instantOf("2026-11-01", "08:00", "America/Toronto")).toEqual(utc("2026-11-01T13:00:00"));
    expect(instantOf("2026-10-31", "23:30", "America/Toronto")).toEqual(utc("2026-11-01T03:30:00"));
  });

  it("moves a time inside the missing hour to just after it", () => {
    // 02:30 does not exist that night; 03:30 summer time is the same number of minutes on.
    const at = instantOf("2027-03-14", "02:30", "America/Toronto");
    expect(at).toEqual(utc("2027-03-14T07:30:00"));
    expect(wallTime(at, "America/Toronto")).toEqual({ day: "2027-03-14", time: "03:30" });
  });

  it("uses the first of the two when an hour happens twice", () => {
    // 01:30 happens at 05:30 UTC (summer time) and again at 06:30 UTC (winter time).
    expect(instantOf("2026-11-01", "01:30", "America/Toronto")).toEqual(utc("2026-11-01T05:30:00"));
  });

  it("handles a zone whose clocks change by half an hour", () => {
    // Lord Howe Island moves 30 minutes: forward at 02:00 on 4 October 2026.
    expect(instantOf("2026-10-04", "08:00", "Australia/Lord_Howe")).toEqual(
      utc("2026-10-03T21:00:00"),
    );
    expect(instantOf("2026-10-03", "08:00", "Australia/Lord_Howe")).toEqual(
      utc("2026-10-02T21:30:00"),
    );
  });

  it("handles zones east of the date line and far from UTC", () => {
    expect(instantOf("2026-11-27", "08:00", "Pacific/Kiritimati")).toEqual(
      utc("2026-11-26T18:00:00"),
    );
    expect(instantOf("2026-11-27", "08:00", "Pacific/Pago_Pago")).toEqual(
      utc("2026-11-27T19:00:00"),
    );
  });
});

describe("the next time a clock time happens", () => {
  const zone = "America/Toronto";

  it("is later today when today's has not passed", () => {
    expect(nextOccurrence("08:00", zone, utc("2026-11-27T12:59:59"))).toEqual({
      at: utc("2026-11-27T13:00:00"),
      day: "2026-11-27",
    });
  });

  it("is tomorrow once today's has passed, or is happening this very moment", () => {
    const tomorrow = { at: utc("2026-11-28T13:00:00"), day: "2026-11-28" };
    expect(nextOccurrence("08:00", zone, utc("2026-11-27T13:00:00"))).toEqual(tomorrow);
    expect(nextOccurrence("08:00", zone, utc("2026-11-27T20:00:00"))).toEqual(tomorrow);
  });

  it("belongs to the local day, not the UTC one", () => {
    // 21:00 in Toronto is 02:00 UTC the next day.
    expect(nextOccurrence("21:00", zone, utc("2026-11-27T15:00:00"))).toEqual({
      at: utc("2026-11-28T02:00:00"),
      day: "2026-11-27",
    });
  });

  it("is 24 hours apart on ordinary days and 23 or 25 across a clock change", () => {
    const hoursToNext = (after: string) => {
      const from = utc(after);
      return (nextOccurrence("08:00", zone, from).at.getTime() - from.getTime()) / 3_600_000;
    };
    expect(hoursToNext("2026-11-27T13:00:00")).toBe(24);
    expect(hoursToNext("2027-03-13T13:00:00")).toBe(23);
    expect(hoursToNext("2026-10-31T12:00:00")).toBe(25);
  });

  it("still happens once on the night an hour is missing, and once when one repeats", () => {
    expect(nextOccurrence("02:30", zone, utc("2027-03-14T06:00:00"))).toEqual({
      at: utc("2027-03-14T07:30:00"),
      day: "2027-03-14",
    });
    // After it has gone at 03:30, the next is the following night at a real 02:30.
    expect(nextOccurrence("02:30", zone, utc("2027-03-14T07:30:00"))).toEqual({
      at: utc("2027-03-15T06:30:00"),
      day: "2027-03-15",
    });
    // The repeated 01:30: after the first, the next is tomorrow's, not the second.
    expect(nextOccurrence("01:30", zone, utc("2026-11-01T05:30:00"))).toEqual({
      at: utc("2026-11-02T06:30:00"),
      day: "2026-11-02",
    });
  });
});

describe("the day a clock time was asked for", () => {
  it("is the day the clocks show, on ordinary days and across most clock changes", () => {
    const zone = "America/Toronto";
    for (const [day, time] of [
      ["2026-11-27", "08:00"],
      ["2026-11-27", "23:59"],
      ["2026-11-28", "00:00"],
      ["2027-03-14", "02:30"],
      ["2026-11-01", "01:30"],
    ] as const) {
      expect(dayAskedFor(instantOf(day, time, zone), time, zone), `${day} ${time}`).toBe(day);
    }
  });

  // West Greenland's missing hour ends at midnight. Skipped where the zone data differs.
  const NUUK = "America/Nuuk";
  const pushed = instantOf("2027-03-27", "23:30", NUUK);
  it.skipIf(wallTime(pushed, NUUK).day !== "2027-03-28")(
    "is the evening before when a clock change pushes the time past midnight",
    () => {
      expect(wallTime(pushed, NUUK)).toEqual({ day: "2027-03-28", time: "00:30" });
      expect(dayAskedFor(pushed, "23:30", NUUK)).toBe("2027-03-27");
      expect(nextOccurrence("23:30", NUUK, new Date(pushed.getTime() - 60_000))).toEqual({
        at: pushed,
        day: "2027-03-27",
      });
      // The next night is its own day.
      const next = nextOccurrence("23:30", NUUK, pushed);
      expect(next.day).toBe("2027-03-28");
      expect(dayAskedFor(next.at, "23:30", NUUK)).toBe("2027-03-28");
    },
  );

  it("falls back to the day the clocks show for a time that never matched", () => {
    const at = new Date("2026-11-27T13:07:00Z");
    expect(dayAskedFor(at, "08:00", "America/Toronto")).toBe("2026-11-27");
  });
});
