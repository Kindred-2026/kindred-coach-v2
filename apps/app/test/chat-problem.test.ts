import { describe, expect, it } from "vitest";
import { MAX_MESSAGE_CHARS } from "../src/shared/chat.ts";
import {
  crisisForUnsendable,
  overLimitBy,
  problemFromEvent,
  problemFromFailure,
} from "../src/shared/chat-problem.ts";
import { CANNOT_REPLY_MESSAGE, CRISIS_MESSAGE } from "../src/shared/crisis.ts";

/*
 * What the chat screen shows when something goes wrong. The server never judges a
 * message it turned away or never received, so these decisions are the safety check
 * for those messages.
 */

const OUTRIGHT = "I want to kill myself";
const WORRYING = "I can't go on like this";
const ORDINARY = "Work has been rough this week.";

const FAILURES = [
  ["signed out", { status: 401, code: "unauthenticated", message: "Sign in to continue." }],
  [
    "terms changed",
    { status: 403, code: "agreement_required", message: "Please review and agree." },
  ],
  [
    "a fault on the server",
    { status: 500, code: "internal_error", message: "Something went wrong on our side." },
  ],
  [
    "the daily limit",
    { status: 429, code: "daily_limit", message: "You've reached today's limit." },
  ],
  ["no answer at all", { status: null, code: null, message: null }],
] as const;

describe("a message the server turned away or never received", () => {
  it.each(FAILURES)("still brings up the crisis message for worrying words (%s)", (_, failure) => {
    for (const text of [OUTRIGHT, WORRYING]) {
      const shown = problemFromFailure(failure, text);
      expect(shown.crisis).toBe(CRISIS_MESSAGE);
      expect(shown.text).not.toBe("");
    }
  });

  it.each(FAILURES)("shows the two helpline numbers with any other message (%s)", (_, failure) => {
    const shown = problemFromFailure(failure, ORDINARY);
    expect(shown.crisis).toBeNull();
    expect(shown.helplines).toBe(true);
  });

  it("does not judge words the server has already judged and stored", () => {
    // Asking again for a reply: the message is saved, and went through the check there.
    const shown = problemFromFailure(FAILURES[2][1], null);
    expect(shown.crisis).toBeNull();
    expect(shown.helplines).toBe(true);
  });

  it("says what will fix it when that is signing in again or reloading", () => {
    const signedOut = problemFromFailure(FAILURES[0][1], ORDINARY);
    expect(signedOut.fix).toBe("sign_in");
    expect(signedOut.text).toContain("not saved");
    // Asking again: the message was saved long ago, so the page must not say otherwise.
    expect(problemFromFailure(FAILURES[0][1], null).text).not.toContain("not saved");

    expect(problemFromFailure(FAILURES[1][1], ORDINARY).fix).toBe("reload");
    expect(problemFromFailure(FAILURES[2][1], ORDINARY).fix).toBeNull();
    expect(problemFromFailure(FAILURES[4][1], ORDINARY).text).toContain("connection");
  });
});

describe("an error reported part-way through an answer", () => {
  it("shows the crisis message the server could not save", () => {
    const shown = problemFromEvent("crisis_unsaved", CRISIS_MESSAGE);
    expect(shown.crisis).toBe(CRISIS_MESSAGE);
    expect(shown.text).not.toBe(CRISIS_MESSAGE);
  });

  it("adds the helpline numbers unless the server's words already carry them", () => {
    expect(problemFromEvent("not_screened", CANNOT_REPLY_MESSAGE).helplines).toBe(false);
    expect(problemFromEvent("interrupted", "The reply was interrupted.").helplines).toBe(true);
  });
});

describe("a draft that is too long to send", () => {
  const padding = "x".repeat(MAX_MESSAGE_CHARS);

  it("is measured the way the server measures it", () => {
    expect(overLimitBy(padding)).toBe(0);
    expect(overLimitBy(`  ${padding}  `)).toBe(0);
    expect(overLimitBy(`${padding}yz`)).toBe(2);
  });

  it("is checked for worrying words here, because it is never sent", () => {
    expect(crisisForUnsendable(`${padding} ${OUTRIGHT}`)).toBe(CRISIS_MESSAGE);
    expect(crisisForUnsendable(`${OUTRIGHT} ${padding}`)).toBe(CRISIS_MESSAGE);
    expect(crisisForUnsendable(`${padding} ${ORDINARY}`)).toBeNull();
    // Short enough to send: the server judges it, and the screen shows nothing early.
    expect(crisisForUnsendable(OUTRIGHT)).toBeNull();
  });
});
