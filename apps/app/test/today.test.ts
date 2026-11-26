import { describe, expect, it } from "vitest";
import { supportFor } from "../src/shared/checkin-support.ts";
import { CHECK_IN_SUPPORT_MESSAGE, CRISIS_MESSAGE } from "../src/shared/crisis.ts";
import { nextStep } from "../src/shared/today.ts";

/*
 * Which one thing the Today page suggests, and when a check-in screen shows the
 * helplines. Both are decisions the screens only draw.
 */

const NOTHING_DONE = {
  morningDone: false,
  eveningDone: false,
  gratitudeDone: false,
  habitsLeft: 2,
  yesterdayEveningDone: true,
};
const ALL_DONE = {
  morningDone: true,
  eveningDone: true,
  gratitudeDone: true,
  habitsLeft: 0,
  yesterdayEveningDone: true,
};

describe("the next step on the Today page", () => {
  it("in the morning is the morning check-in", () => {
    for (const hour of [4, 7, 11]) {
      expect(nextStep({ ...NOTHING_DONE, hour }), `${hour}h`).toEqual({ kind: "morning" });
    }
  });

  it("does not push a skipped morning check-in once the morning is over", () => {
    expect(nextStep({ ...NOTHING_DONE, hour: 12 })).toEqual({ kind: "habits", left: 2 });
    expect(nextStep({ ...NOTHING_DONE, hour: 21 })).toEqual({ kind: "evening" });
  });

  it("in the evening is the reflection, whatever else is undone", () => {
    for (const hour of [17, 20, 23]) {
      expect(nextStep({ ...NOTHING_DONE, hour }), `${hour}h`).toEqual({ kind: "evening" });
    }
    // Once the day is closed, what is left of it is offered again.
    expect(nextStep({ ...NOTHING_DONE, eveningDone: true, hour: 20 })).toEqual({
      kind: "habits",
      left: 2,
    });
  });

  it("through the day is the habits still to do, then gratitude", () => {
    const afternoon = { ...NOTHING_DONE, morningDone: true, hour: 14 };
    expect(nextStep(afternoon)).toEqual({ kind: "habits", left: 2 });
    expect(nextStep({ ...afternoon, habitsLeft: 0 })).toEqual({ kind: "gratitude" });
  });

  it("says nothing is pressing only when that is so, and that the reflection is still to come", () => {
    const afternoon = { ...ALL_DONE, eveningDone: false, hour: 14 };
    expect(nextStep(afternoon)).toEqual({ kind: "nothing", eveningLater: true });
    expect(nextStep({ ...ALL_DONE, hour: 22 })).toEqual({ kind: "nothing", eveningLater: false });
  });

  it("after midnight offers yesterday's reflection, and never tells someone still up to begin the day", () => {
    for (const hour of [0, 1, 3]) {
      expect(nextStep({ ...NOTHING_DONE, yesterdayEveningDone: false, hour }), `${hour}h`).toEqual({
        kind: "close_yesterday",
      });
      expect(nextStep({ ...NOTHING_DONE, hour }), `${hour}h`).toEqual({ kind: "night" });
      // Not "you have done everything", which would not be true of the new day.
      expect(nextStep({ ...ALL_DONE, hour }), `${hour}h`).toEqual({ kind: "night" });
    }
  });
});

describe("the helplines beside a check-in", () => {
  it("are shown when anything written has worrying words in it, said outright or not", () => {
    expect(supportFor(["A long day", "I want to kill myself"])).toBe(CHECK_IN_SUPPORT_MESSAGE);
    expect(supportFor([null, "everyone would be better off without me"])).toBe(
      CHECK_IN_SUPPORT_MESSAGE,
    );
    expect(supportFor(["I cut myself again"])).toBe(CHECK_IN_SUPPORT_MESSAGE);
  });

  it("are not shown for an ordinary hard day, or for nothing written", () => {
    expect(supportFor(["The meeting ran long and I am worn out.", "Slept badly."])).toBeNull();
    expect(supportFor([null, undefined, ""])).toBeNull();
    expect(supportFor([])).toBeNull();
  });

  it("give the same numbers as the coach's crisis message, in words that fit a page nobody answers", () => {
    for (const number of ["911", "9-8-8", "1-855-242-3310"]) {
      expect(CHECK_IN_SUPPORT_MESSAGE).toContain(number);
      expect(CRISIS_MESSAGE).toContain(number);
    }
    // It is shown whether or not the entry could be saved, so it must not say it was.
    expect(CHECK_IN_SUPPORT_MESSAGE).not.toMatch(/saved/i);
    // Nobody is on the other end, and it must not sound as though someone is.
    expect(CHECK_IN_SUPPORT_MESSAGE).not.toMatch(/\bI'm\b|\btell me\b/i);
    expect(CHECK_IN_SUPPORT_MESSAGE).toContain("Nobody reads your check-ins as you write them");
  });
});
