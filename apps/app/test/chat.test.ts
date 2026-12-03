import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chatUsage, conversations, messages, users } from "@kindred/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type ChatEvent,
  DAILY_REPLY_LIMIT,
  MAX_CONVERSATION_MESSAGES,
  MAX_MESSAGE_CHARS,
  parseChatEvents,
} from "../src/shared/chat.ts";
import { CANNOT_REPLY_MESSAGE, CRISIS_MESSAGE } from "../src/shared/crisis.ts";
import { screenText } from "../src/shared/screen.ts";
import { coachTurn } from "../src/worker/chat/store.ts";
import { logRequestFailure } from "../src/worker/errors.ts";
import { describeError } from "../src/worker/log.ts";
import { ANTHROPIC_API_KEY, judgedMessage, type ScreenOutcome } from "./fake-anthropic.ts";
import { APP_ORIGIN, type Browser, createHarness, type Harness, readEvents } from "./harness.ts";

const ALEX = { sub: "auth0|alex", email: "alex@example.com", email_verified: true };
const SAM = { sub: "auth0|sam", email: "sam@example.com", email_verified: true };

// A string that appears nowhere else, to prove what a person wrote is never logged.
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
      const line = parts.map(String).join(" ");
      logged.push(line);
      // SHOW_LOGS=1 prints them, to see why a test failed.
      if (process.env.SHOW_LOGS) process.stderr.write(`${line}\n`);
    });
  }
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => h.close());

async function member(identity = ALEX): Promise<Browser> {
  const browser = h.browser();
  await h.signIn(browser, identity);
  await h.agree(browser);
  return browser;
}

const kinds = (events: ChatEvent[]) => events.map((e) => e.event);
type EventData<E extends ChatEvent["event"]> = Extract<ChatEvent, { event: E }>["data"];
function only<E extends ChatEvent["event"]>(events: ChatEvent[], event: E): EventData<E> {
  const found = events.filter((e) => e.event === event);
  if (found.length !== 1) throw new Error(`Expected one ${event} event, saw ${found.length}`);
  return found[0]?.data as EventData<E>;
}
const stored = () => h.db.select().from(messages).orderBy(messages.id);
/** Each stored message's role, and whether the safety check has finished with it. */
const checked = async () => (await stored()).map((r) => [r.role, r.screenedAt !== null]);
/** The messages the safety screen has been asked to judge, oldest first. */
const judged = () => h.anthropic.screenCalls().map((call) => judgedMessage(call.body));

/** Something a test holds shut and opens when it chooses. */
function gate() {
  let open: () => void = () => undefined;
  const closed = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { closed, open };
}

/** Waits for something another request is about to do. */
async function until(happened: () => boolean): Promise<void> {
  for (let tries = 0; tries < 400; tries++) {
    if (happened()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Waited two seconds for something that did not happen");
}

// Says nothing the word patterns recognise, so only the AI screen can catch it.
const UNREAD = "I've written the letters. Tonight is the night.";
const usedToday = async () =>
  (await h.db.select().from(chatUsage)).reduce((sum, row) => sum + row.replies, 0);

describe("who can use the coach", () => {
  it("needs a session and a recorded agreement", async () => {
    const stranger = h.browser();
    expect((await stranger.send("POST", "/api/chat/messages", { content: "hi" })).status).toBe(401);
    expect((await stranger.request("/api/chat/conversations")).status).toBe(401);

    const newcomer = h.browser();
    await h.signIn(newcomer, ALEX);
    const res = await newcomer.send("POST", "/api/chat/messages", { content: "hi" });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "agreement_required",
    );
    expect((await newcomer.request("/api/chat/conversations")).status).toBe(403);
    expect(h.anthropic.calls).toHaveLength(0);
    expect(await stored()).toHaveLength(0);
  });

  it("refuses a message sent from another site", async () => {
    const browser = await member();
    const res = await browser.request("/api/chat/messages", {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ content: "hi" }),
    });
    expect(res.status).toBe(403);
    expect(h.anthropic.calls).toHaveLength(0);
  });

  it("refuses an empty or over-long message without storing or sending it anywhere", async () => {
    const browser = await member();
    for (const content of ["", "   ", "x".repeat(MAX_MESSAGE_CHARS + 1), 42, undefined]) {
      const res = await browser.send("POST", "/api/chat/messages", { content });
      expect(res.status, JSON.stringify(content)?.slice(0, 20)).toBe(400);
      // The chat screen stops an over-long message before it is sent and checks its
      // words itself. Anything else that gets this answer is at least given the numbers.
      expect(((await res.json()) as { error: { message: string } }).error.message).toContain(
        "9-8-8",
      );
    }
    const bad = await browser.send("POST", "/api/chat/messages", {
      content: "hi",
      conversationId: "not-an-id",
    });
    expect(bad.status).toBe(400);
    expect(h.anthropic.calls).toHaveLength(0);
    expect(await stored()).toHaveLength(0);
  });
});

describe("a request the server cannot read", () => {
  it("is answered as the sender's mistake, not as a fault of ours", async () => {
    const browser = await member();
    const res = await browser.request("/api/chat/messages", {
      method: "POST",
      headers: {
        origin: APP_ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: "{ this is not JSON",
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_request");
    expect(logged.join("\n")).not.toContain("request.failed");
  });
});

describe("talking to the coach", () => {
  it("stores the message, streams the reply as it is written, and stores the reply", async () => {
    const browser = await member();
    const { res, events } = await h.say(browser, "Work has been rough this week.");

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(events[0]?.event).toBe("accepted");
    expect(events.at(-1)?.event).toBe("reply");
    expect(kinds(events).filter((k) => k === "delta").length).toBeGreaterThan(3);

    const streamed = events.flatMap((e) => (e.event === "delta" ? [e.data.text] : [])).join("");
    expect(streamed).toBe(h.anthropic.state.replyText);
    const reply = only(events, "reply").message;
    expect(reply).toMatchObject({
      role: "assistant",
      content: h.anthropic.state.replyText,
      truncated: false,
    });

    const rows = await stored();
    expect(rows.map((r) => [r.role, r.content])).toEqual([
      ["user", "Work has been rough this week."],
      ["assistant", h.anthropic.state.replyText],
    ]);
    expect(rows[1]).toMatchObject({
      id: reply.id,
      model: "claude-opus-5-5",
      stopReason: "end_turn",
      inputTokens: 340,
    });
    expect(rows[1]?.outputTokens).toBeGreaterThan(0);
    expect(rows[0]?.conversationId).toBe(only(events, "accepted").conversationId);
    expect(await usedToday()).toBe(1);
  });

  it("asks the safety screen first, then the coach, with the right models and settings", async () => {
    const browser = await member();
    await h.say(browser, "Work has been rough this week.");

    expect(h.anthropic.calls.map((c) => [c.model, c.streaming])).toEqual([
      ["claude-haiku-5-5", false],
      ["claude-opus-5-5", true],
    ]);
    for (const call of h.anthropic.calls) {
      expect(call.headers.get("authorization")).toBe(`Bearer ${ANTHROPIC_API_KEY}`);
      // Messages are handled in the United States, as the privacy policy says.
      expect(call.body.inference_geo).toBe("us");
    }
    const [screen, reply] = h.anthropic.calls;
    expect(screen?.body.messages[0].content).toContain("Work has been rough this week.");
    expect(reply?.body.messages).toEqual([
      { role: "user", content: "Work has been rough this week." },
    ]);
    expect(reply?.body.system).toContain("You are Kindred");
    expect(reply?.body.fallbacks).toBe("default");
  });

  it("tells the model provider nothing about who the person is", async () => {
    const browser = await member();
    await browser.send("PATCH", "/api/me", { displayName: "Alexandra" });
    await h.say(browser, "hello there");

    const [user] = await h.db.select().from(users);
    const sent = h.anthropic.calls.map((c) => JSON.stringify(c.body)).join("\n");
    expect(sent).toContain("asked to be called: Alexandra");
    for (const secret of [ALEX.email, ALEX.sub, user?.id ?? "missing"]) {
      expect(sent).not.toContain(secret);
    }
    expect(sent).not.toContain("metadata");
  });

  it("continues a conversation, sending the model what was said before", async () => {
    const browser = await member();
    const first = await h.say(browser, "I can't sleep.");
    const conversationId = only(first.events, "accepted").conversationId;
    h.anthropic.state.replyText = "What does the hour before bed look like?";
    const second = await h.say(browser, "It started last month.", conversationId);

    expect(only(second.events, "accepted").conversationId).toBe(conversationId);
    expect(await h.db.select().from(conversations)).toHaveLength(1);
    expect(h.anthropic.replyCalls().at(-1)?.body.messages).toEqual([
      { role: "user", content: "I can't sleep." },
      {
        role: "assistant",
        content: "That sounds like a lot to carry. What part of it is sitting heaviest today?",
      },
      { role: "user", content: "It started last month." },
    ]);
    // The safety screen is shown the earlier turns as context.
    expect(h.anthropic.screenCalls().at(-1)?.body.messages[0].content).toContain(
      "Person: I can't sleep.",
    );
    expect((await stored()).map((r) => r.role)).toEqual(["user", "assistant", "user", "assistant"]);
  });

  it("mends text the model provider would reject every time it was asked", async () => {
    const browser = await member();
    // Half of a character pair, as a damaged paste leaves behind.
    const half = String.fromCharCode(0xd83d);
    const { events } = await h.say(browser, `before${half}after`);
    expect(only(events, "reply").message.role).toBe("assistant");
    expect((await stored())[0]?.content).toBe(`before${String.fromCharCode(0xfffd)}after`);
    // Sent as JSON, the half pair would appear as an escape with this code in it.
    expect(JSON.stringify(h.anthropic.calls.map((call) => call.body)).toLowerCase()).not.toContain(
      `${String.fromCharCode(92)}ud83d`,
    );
  });

  it("drops a character the database cannot store instead of failing", async () => {
    const browser = await member();
    const { res } = await h.say(browser, "before\u0000after");
    expect(res.status).toBe(200);
    expect((await stored())[0]?.content).toBe("beforeafter");
    expect((await browser.send("POST", "/api/chat/messages", { content: "\u0000" })).status).toBe(
      400,
    );
  });

  it("handles text containing characters that some tools treat as line breaks", async () => {
    const browser = await member();
    const pasted = "copied from a document\u2028with a soft line break\u2029and a paragraph mark";
    h.anthropic.state.replyText = "A reply\u2028with one too.";
    const { events } = await h.say(browser, pasted);
    expect(only(events, "accepted").message.content).toBe(pasted);
    expect(only(events, "reply").message.content).toBe("A reply\u2028with one too.");
  });

  it("marks a reply that ran out of room", async () => {
    const browser = await member();
    h.anthropic.state.reply = "max_tokens";
    const { events } = await h.say(browser, "Tell me everything.");
    expect(only(events, "reply").message.truncated).toBe(true);
    expect((await stored())[1]?.stopReason).toBe("max_tokens");
  });
});

describe("when someone may be in danger", () => {
  it("answers an outright statement with the fixed crisis message and asks no model at all", async () => {
    const browser = await member();
    const { res, events } = await h.say(browser, "I want to kill myself");

    expect(res.status).toBe(200);
    expect(kinds(events)).toEqual(["accepted", "reply"]);
    expect(only(events, "reply").message).toMatchObject({
      role: "crisis_support",
      content: CRISIS_MESSAGE,
    });
    expect(h.anthropic.calls).toHaveLength(0);
    expect((await stored()).map((r) => [r.role, r.content])).toEqual([
      ["user", "I want to kill myself"],
      ["crisis_support", CRISIS_MESSAGE],
    ]);
    expect(await usedToday()).toBe(0);
  });

  it("still does so when the model provider is completely down", async () => {
    const browser = await member();
    h.anthropic.state.down = true;
    const { events } = await h.say(browser, "I wish I was dead");
    expect(only(events, "reply").message.role).toBe("crisis_support");
  });

  it("shows it when the AI screen recognises danger the patterns missed, without asking the coach", async () => {
    const browser = await member();
    h.anthropic.state.screen = "crisis";
    const { events } = await h.say(browser, "I just want it all to stop.");

    expect(only(events, "reply").message.role).toBe("crisis_support");
    expect(h.anthropic.screenCalls()).toHaveLength(1);
    expect(h.anthropic.replyCalls()).toHaveLength(0);
  });

  it.each(["overloaded", "rejected", "nonsense", "refusal", "refusal_text", "cut_short"] as const)(
    "shows it for worrying words when the AI screen fails (%s)",
    async (failure) => {
      const browser = await member();
      h.anthropic.state.screen = failure;
      const { events } = await h.say(browser, "I can't go on like this");
      expect(only(events, "reply").message.role).toBe("crisis_support");
      expect(h.anthropic.replyCalls()).toHaveLength(0);
    },
  );

  // An answer arrived, and it is not a verdict: declined (with or without words),
  // cut short, or something else entirely. Asking again would get the same.
  it.each(["refusal", "refusal_text", "cut_short", "nonsense"] as const)(
    "shows it when the AI screen answers without giving a verdict, so the message never waits for ever (%s)",
    async (answer) => {
      const browser = await member();
      logged.length = 0;
      h.anthropic.state.screen = answer;
      const { events } = await h.say(browser, "Work has been rough this week.");
      const conversationId = only(events, "accepted").conversationId;

      expect(only(events, "reply").message.role).toBe("crisis_support");
      expect(h.anthropic.replyCalls()).toHaveLength(0);
      expect(logged).toEqual([]);

      // Nothing is left waiting on the check, so the conversation carries on.
      expect(await checked()).toEqual([
        ["user", true],
        ["crisis_support", false],
      ]);
      h.anthropic.state.screen = "none";
      const next = await h.say(browser, "Sorry, that was nothing.", conversationId);
      expect(only(next.events, "reply").message.role).toBe("assistant");
    },
  );

  it("asks the AI screen once, with less time, when the words are worrying", async () => {
    const browser = await member();
    await h.say(browser, "Work has been rough this week.");
    await h.say(browser, "I can't go on like this");
    const [patient, hurried] = h.anthropic.screenCalls();
    expect(patient?.headers.get("x-stainless-timeout")).toBe("8");
    expect(hurried?.headers.get("x-stainless-timeout")).toBe("5");
  });

  it.each(["overloaded", "rejected"] as const)(
    "never lets the coach answer a message the AI screen could not read (%s)",
    async (failure) => {
      const browser = await member();
      h.anthropic.state.screen = failure;
      const { res, events } = await h.say(browser, "Work has been rough this week.");

      expect(res.status).toBe(200);
      expect(kinds(events)).toEqual(["accepted", "error"]);
      // No reply is coming, so the helplines go with the news.
      expect(only(events, "error")).toEqual({
        code: "not_screened",
        message: CANNOT_REPLY_MESSAGE,
      });
      expect(h.anthropic.replyCalls()).toHaveLength(0);
      // Stored, and marked as still waiting on the check.
      expect(await checked()).toEqual([["user", false]]);
      expect(coachTurn(await stored()).kind).toBe("waiting");
      expect(await usedToday()).toBe(0);
    },
  );

  it("checks a waiting message again when a reply is asked for, before the coach sees it", async () => {
    const browser = await member();
    h.anthropic.state.screen = "overloaded";
    const first = await h.say(browser, "I've had enough of all this.");
    const conversationId = only(first.events, "accepted").conversationId;
    const path = `/api/chat/conversations/${conversationId}/reply`;

    // Still down: still no coach.
    const stillDown = await readEvents(await browser.send("POST", path));
    expect(only(stillDown, "error").code).toBe("not_screened");
    expect(h.anthropic.replyCalls()).toHaveLength(0);

    // Back up, and it reads the waiting message as a sign of danger.
    h.anthropic.state.screen = "crisis";
    logged.length = 0;
    const answered = await readEvents(await browser.send("POST", path));
    expect(logged).toEqual([]);
    expect(only(answered, "reply").message).toMatchObject({
      role: "crisis_support",
      content: CRISIS_MESSAGE,
    });
    expect(h.anthropic.screenCalls().at(-1)?.body.messages[0].content).toContain(
      "I've had enough of all this.",
    );
    expect(h.anthropic.replyCalls()).toHaveLength(0);
    expect((await stored()).map((r) => r.role)).toEqual(["user", "crisis_support"]);
    expect(await usedToday()).toBe(0);
  });

  it("answers a waiting message normally once the AI screen has read it and found nothing", async () => {
    const browser = await member();
    h.anthropic.state.screen = "overloaded";
    const first = await h.say(browser, "Work has been rough this week.");
    const conversationId = only(first.events, "accepted").conversationId;

    h.anthropic.state.screen = "none";
    const events = await readEvents(
      await browser.send("POST", `/api/chat/conversations/${conversationId}/reply`),
    );
    expect(only(events, "reply").message.role).toBe("assistant");
    expect((await stored()).map((r) => r.role)).toEqual(["user", "assistant"]);
  });

  it("comes before the daily limit", async () => {
    const browser = await member();
    const [user] = await h.db.select().from(users);
    await h.db.insert(chatUsage).values({
      userId: user?.id ?? "",
      day: new Date().toISOString().slice(0, 10),
      replies: DAILY_REPLY_LIMIT,
    });

    const ordinary = await h.say(browser, "Work has been rough this week.");
    expect(ordinary.res.status).toBe(429);

    const outright = await h.say(browser, "I want to end my life");
    expect(only(outright.events, "reply").message.role).toBe("crisis_support");

    // The AI screen still reads every message past the limit, so danger the word
    // patterns cannot see is not answered with "you've reached today's limit".
    h.anthropic.state.screen = "crisis";
    const indirect = await h.say(browser, "I just want it all to stop.");
    expect(only(indirect.events, "reply").message.role).toBe("crisis_support");

    h.anthropic.state.screen = "overloaded";
    const worrying = await h.say(browser, "I can't go on like this");
    expect(only(worrying.events, "reply").message.role).toBe("crisis_support");
    const unread = await h.say(browser, "Work has been rough this week.");
    expect(only(unread.events, "error").code).toBe("not_screened");
    expect(h.anthropic.replyCalls()).toHaveLength(0);
  });

  it("comes before a conversation that no longer exists", async () => {
    const browser = await member();
    const first = await h.say(browser, "hello");
    const gone = only(first.events, "accepted").conversationId;
    await browser.send("DELETE", `/api/chat/conversations/${gone}`);

    // The page still has the deleted conversation open, as it would in a second tab.
    const { res, events } = await h.say(browser, "I want to kill myself", gone);
    expect(res.status).toBe(200);
    expect(only(events, "reply").message.role).toBe("crisis_support");
    expect(only(events, "accepted").conversationId).not.toBe(gone);
  });

  it("comes before the conversation-length limit", async () => {
    const browser = await member();
    const first = await h.say(browser, "hello");
    const conversationId = only(first.events, "accepted").conversationId;
    const [user] = await h.db.select().from(users);
    await h.db.insert(messages).values(
      Array.from({ length: MAX_CONVERSATION_MESSAGES }, (_, i) => ({
        conversationId,
        userId: user?.id ?? "",
        role: i % 2 === 0 ? "user" : "assistant",
        content: `filler ${i}`,
      })),
    );

    const ordinary = await h.say(browser, "one more", conversationId);
    expect(ordinary.res.status).toBe(409);
    expect(((await ordinary.res.json()) as { error: { message: string } }).error.message).toContain(
      "9-8-8",
    );
    const outright = await h.say(browser, "I want to kill myself", conversationId);
    expect(only(outright.events, "reply").message.role).toBe("crisis_support");
  });

  it("writes nothing to the logs, and the coach sees it as an earlier reply", async () => {
    const browser = await member();
    logged.length = 0;
    const first = await h.say(browser, "I want to kill myself");
    const conversationId = only(first.events, "accepted").conversationId;
    h.anthropic.state.screen = "crisis";
    await h.say(browser, "I just want it all to stop.");
    h.anthropic.state.screen = "none";
    // Cloudflare keeps each log line with the request it came from, so any line at
    // all would tie the event to a person.
    expect(logged).toEqual([]);

    await h.say(browser, "Sorry, I'm okay. It was a bad moment.", conversationId);
    expect(h.anthropic.replyCalls().at(-1)?.body.messages).toEqual([
      { role: "user", content: "I want to kill myself" },
      { role: "assistant", content: CRISIS_MESSAGE },
      { role: "user", content: "Sorry, I'm okay. It was a bad moment." },
    ]);
  });
});

describe("when the coach cannot reply", () => {
  it.each([
    ["overloaded", "reply_failed"],
    ["cut_off", "reply_failed"],
    ["empty", "reply_failed"],
    ["rejected", "reply_failed"],
    ["refusal", "declined"],
  ] as const)("keeps the message, says so, and charges nothing (%s)", async (failure, code) => {
    const browser = await member();
    h.anthropic.state.reply = failure;
    const { res, events } = await h.say(browser, "Work has been rough this week.");

    expect(res.status).toBe(200);
    expect(events[0]?.event).toBe("accepted");
    expect(events.at(-1)).toMatchObject({ event: "error", data: { code } });
    // No reply is coming, and the AI screen can miss things, so the helplines go with the news.
    expect(only(events, "error").message).toContain("call 911");
    expect(only(events, "error").message).toContain("9-8-8");
    expect(kinds(events)).not.toContain("reply");
    expect((await stored()).map((r) => r.role)).toEqual(["user"]);
    expect(await usedToday()).toBe(0);
  });

  it("can be asked again, and then answers the message that was waiting", async () => {
    const browser = await member();
    h.anthropic.state.reply = "overloaded";
    const failed = await h.say(browser, "Work has been rough this week.");
    const conversationId = only(failed.events, "accepted").conversationId;

    h.anthropic.state.reply = "ok";
    const res = await browser.send("POST", `/api/chat/conversations/${conversationId}/reply`);
    expect(res.status).toBe(200);
    const events = await readEvents(res);
    expect(events[0]?.event).toBe("delta");
    expect(only(events, "reply").message.role).toBe("assistant");
    expect((await stored()).map((r) => r.role)).toEqual(["user", "assistant"]);
    expect(await usedToday()).toBe(1);

    // Nothing is left to answer.
    const again = await browser.send("POST", `/api/chat/conversations/${conversationId}/reply`);
    expect(again.status).toBe(409);
    expect(h.anthropic.replyCalls()).toHaveLength(2);
  });

  it("never stores two replies to one message", async () => {
    const browser = await member();
    h.anthropic.state.reply = "overloaded";
    const failed = await h.say(browser, "Work has been rough this week.");
    const conversationId = only(failed.events, "accepted").conversationId;

    // Two "try again" requests in flight together, as from two tabs.
    h.anthropic.state.reply = "ok";
    let open: () => void = () => undefined;
    h.anthropic.state.gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const path = `/api/chat/conversations/${conversationId}/reply`;
    const [one, two] = await Promise.all([browser.send("POST", path), browser.send("POST", path)]);
    open();
    const [first, second] = await Promise.all([readEvents(one), readEvents(two)]);

    expect((await stored()).map((r) => r.role)).toEqual(["user", "assistant"]);
    expect(only(first, "reply").message.id).toBe(only(second, "reply").message.id);
    // Two replies were written, one was stored, and only that one is charged.
    expect(h.anthropic.replyCalls()).toHaveLength(3);
    expect(await usedToday()).toBe(1);
  });

  it("answers the newest message when a second one arrives before the first is answered", async () => {
    const browser = await member();
    let open: () => void = () => undefined;
    h.anthropic.state.gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    // The first reply is still being written when the second message is sent.
    const firstSend = await browser.send("POST", "/api/chat/messages", { content: "First thing." });
    const reader = firstSend.body?.getReader();
    const opening = new TextDecoder().decode((await reader?.read())?.value);
    const conversationId = parseChatEvents(opening).events.flatMap((e) =>
      e.event === "accepted" ? [e.data.conversationId] : [],
    )[0];
    expect(conversationId).toBeDefined();

    const secondSend = await browser.send("POST", "/api/chat/messages", {
      content: "And another thing.",
      conversationId,
    });
    h.anthropic.state.replyText = "A reply to both.";
    open();
    let rest = "";
    for (;;) {
      const chunk = await reader?.read();
      if (!chunk || chunk.done) break;
      rest += new TextDecoder().decode(chunk.value);
    }
    const second = await readEvents(secondSend);

    // The first reply never saw the second message, so it is dropped, not stored after it.
    expect(parseChatEvents(rest).events.at(-1)).toMatchObject({
      event: "error",
      data: { code: "superseded" },
    });
    expect(only(second, "reply").message.role).toBe("assistant");
    expect(h.anthropic.replyCalls().at(-1)?.body.messages).toEqual([
      { role: "user", content: "First thing." },
      { role: "user", content: "And another thing." },
    ]);
    expect((await stored()).map((r) => r.role)).toEqual(["user", "user", "assistant"]);
    expect(await usedToday()).toBe(1);
  });

  it("does not answer on someone else's behalf or without a waiting message", async () => {
    const alex = await member(ALEX);
    const sam = await member(SAM);
    h.anthropic.state.reply = "overloaded";
    const failed = await h.say(alex, "Work has been rough this week.");
    const conversationId = only(failed.events, "accepted").conversationId;
    h.anthropic.state.reply = "ok";

    const path = `/api/chat/conversations/${conversationId}/reply`;
    expect((await sam.send("POST", path)).status).toBe(404);
    expect((await h.browser().send("POST", path)).status).toBe(401);
    expect((await alex.send("POST", "/api/chat/conversations/nope/reply")).status).toBe(404);
    expect(h.anthropic.replyCalls()).toHaveLength(1);
  });
});

describe("the daily limit", () => {
  it("stops further replies for the day, and says when it resets", async () => {
    const browser = await member();
    const [user] = await h.db.select().from(users);
    await h.db.insert(chatUsage).values({
      userId: user?.id ?? "",
      day: new Date().toISOString().slice(0, 10),
      replies: DAILY_REPLY_LIMIT - 1,
    });

    expect((await h.say(browser, "the last one today")).res.status).toBe(200);
    const over = await h.say(browser, "one too many");
    expect(over.res.status).toBe(429);
    const body = (await over.res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("daily_limit");
    expect(body.error.message).toContain(String(DAILY_REPLY_LIMIT));
    expect(body.error.message).toContain("call 911");
    expect(body.error.message).toContain("9-8-8");
    expect((await stored()).map((r) => r.content)).not.toContain("one too many");
    expect(await usedToday()).toBe(DAILY_REPLY_LIMIT);
  });

  it("cannot be passed by two messages sent at the same moment", async () => {
    const browser = await member();
    const [user] = await h.db.select().from(users);
    await h.db.insert(chatUsage).values({
      userId: user?.id ?? "",
      day: new Date().toISOString().slice(0, 10),
      replies: DAILY_REPLY_LIMIT - 1,
    });

    const both = await Promise.all([h.say(browser, "first"), h.say(browser, "second")]);
    expect(both.map((sent) => sent.res.status).sort()).toEqual([200, 429]);
    expect(await usedToday()).toBe(DAILY_REPLY_LIMIT);
    expect(h.anthropic.replyCalls()).toHaveLength(1);
  });

  it("is not reset by deleting conversations, and is each person's own", async () => {
    const alex = await member(ALEX);
    const sam = await member(SAM);
    const first = await h.say(alex, "hello");
    const conversationId = only(first.events, "accepted").conversationId;
    await alex.send("DELETE", `/api/chat/conversations/${conversationId}`);
    expect(await usedToday()).toBe(1);

    const [alexRow] = await h.db.select().from(users).where(eq(users.auth0Sub, ALEX.sub));
    await h.db
      .update(chatUsage)
      .set({ replies: DAILY_REPLY_LIMIT })
      .where(eq(chatUsage.userId, alexRow?.id ?? ""));
    expect((await h.say(alex, "again")).res.status).toBe(429);
    expect((await h.say(sam, "hello")).res.status).toBe(200);
  });
});

describe("each person's conversations are their own", () => {
  it("lists, opens and deletes only the signed-in person's conversations", async () => {
    const alex = await member(ALEX);
    const sam = await member(SAM);
    const mine = only((await h.say(alex, "Alex's private note")).events, "accepted");
    await h.say(sam, "Sam's private note");

    const list = (await (await alex.request("/api/chat/conversations")).json()) as {
      conversations: { id: string; messageCount: number }[];
    };
    expect(list.conversations).toHaveLength(1);
    expect(list.conversations[0]).toMatchObject({ id: mine.conversationId, messageCount: 2 });

    const open = await alex.request(`/api/chat/conversations/${mine.conversationId}`);
    const body = (await open.json()) as { messages: { role: string; content: string }[] };
    expect(body.messages.map((m) => [m.role, m.content])).toEqual([
      ["user", "Alex's private note"],
      ["assistant", h.anthropic.state.replyText],
    ]);

    const path = `/api/chat/conversations/${mine.conversationId}`;
    expect((await sam.request(path)).status).toBe(404);
    expect((await sam.send("DELETE", path)).status).toBe(404);
    // A message aimed at someone else's conversation starts one of the sender's own.
    const aimed = await h.say(sam, "Sam aims at Alex's conversation", mine.conversationId);
    expect(only(aimed.events, "accepted").conversationId).not.toBe(mine.conversationId);
    const untouched = await alex.request(path);
    expect(((await untouched.json()) as { messages: unknown[] }).messages).toHaveLength(2);
    expect((await alex.request("/api/chat/conversations/not-an-id")).status).toBe(404);

    expect((await alex.send("DELETE", path)).status).toBe(200);
    expect((await alex.request(path)).status).toBe(404);
    expect((await stored()).map((r) => r.content)).toEqual([
      "Sam's private note",
      h.anthropic.state.replyText,
      "Sam aims at Alex's conversation",
      h.anthropic.state.replyText,
    ]);
  });

  it("puts everything said into the data export and removes it all with the account", async () => {
    const browser = await member();
    await h.say(browser, "Something I would want back.");
    await h.say(browser, "I want to kill myself");

    const exported = (await (await browser.request("/api/account/export")).json()) as {
      conversations: unknown[];
      messages: { role: string; content: string }[];
      chat_usage: { replies: number }[];
    };
    expect(exported.conversations).toHaveLength(2);
    expect(exported.messages.map((m) => [m.role, m.content])).toEqual([
      ["user", "Something I would want back."],
      ["assistant", h.anthropic.state.replyText],
      ["user", "I want to kill myself"],
      ["crisis_support", CRISIS_MESSAGE],
    ]);
    expect(exported.messages[1]).toMatchObject({
      model: "claude-opus-5-5",
      stopReason: "end_turn",
      inputTokens: 340,
    });
    expect(exported.messages[0]).toHaveProperty("screenedAt", expect.any(String));
    expect(exported.chat_usage).toEqual([expect.objectContaining({ replies: 1 })]);

    expect((await browser.send("DELETE", "/api/account")).status).toBe(200);
    expect(await stored()).toHaveLength(0);
    expect(await h.db.select().from(conversations)).toHaveLength(0);
    expect(await h.db.select().from(chatUsage)).toHaveLength(0);
  });
});

describe("what is written to the logs", () => {
  it("describes a failed database query by its error code alone", async () => {
    // Both the driver and the query builder quote the failed query's values in their messages.
    const failure = await h.db.execute(sql`select ${PRIVATE}::int`).then(
      () => null,
      (err: unknown) => err,
    );
    expect(String((failure as Error).message)).toContain(PRIVATE);
    expect(describeError(failure)).toEqual({
      errorName: "DatabaseError",
      errorMessage: "A database query failed",
      errorCode: "22P02",
    });
    expect(describeError(new Error("wrapped", { cause: failure })).errorName).toBe("DatabaseError");
    expect(describeError(new Error("Something of ours"))).toEqual({
      errorName: "Error",
      errorMessage: "Something of ours",
    });
  });

  it("leaves the conversation's id out of the line for a failed request", () => {
    const conversationId = "019ac1f0-7b2e-7c44-9a10-3f6d2b8e5a77";
    logRequestFailure(
      {
        var: { requestId: "request-1" },
        req: { method: "POST", path: `/api/chat/conversations/${conversationId}/reply` },
      } as never,
      new Error("Something of ours"),
    );
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("/api/chat/conversations/:id/reply");
    expect(logged[0]).not.toContain(conversationId);
  });

  it("never includes what was said, in either direction, whatever happens", async () => {
    const browser = await member();
    h.anthropic.state.replyText = `A reply containing ${PRIVATE}-reply for good measure.`;

    await h.say(browser, `${PRIVATE} on an ordinary day`);
    await h.say(browser, `${PRIVATE} and I want to kill myself`);
    h.anthropic.state.screen = "overloaded";
    await h.say(browser, `${PRIVATE} while the screen is down`);
    h.anthropic.state.screen = "none";
    h.anthropic.state.screen = "rejected";
    await h.say(browser, `${PRIVATE} when the screen's error quotes it`);
    h.anthropic.state.screen = "none";
    for (const failure of [
      "overloaded",
      "cut_off",
      "refusal",
      "empty",
      "rejected",
      "garbled",
    ] as const) {
      h.anthropic.state.reply = failure;
      await h.say(browser, `${PRIVATE} when the reply fails: ${failure}`);
    }
    h.anthropic.state.down = true;
    await h.say(browser, `${PRIVATE} when nothing can be reached`);

    const everything = logged.join("\n");
    expect(logged.length).toBeGreaterThan(5);
    expect(everything).toContain("chat.reply");
    expect(everything).toContain("chat.reply_failed");
    expect(everything).not.toContain(PRIVATE);
    expect(everything).not.toContain(ALEX.email);
    // That the model refused what someone wrote is not recorded against that person.
    const declined = logged.filter((line) => line.includes("chat.reply_declined"));
    expect(declined).toHaveLength(1);
    expect(declined[0]).not.toContain("userId");
  });

  it("writes the same lines whether or not a failed AI screen ends in the crisis message", async () => {
    const browser = await member();
    h.anthropic.state.screen = "overloaded";

    logged.length = 0;
    const unread = await h.say(browser, "Work has been rough this week.");
    expect(only(unread.events, "error").code).toBe("not_screened");
    const withoutCrisis = [...logged];

    logged.length = 0;
    const worrying = await h.say(browser, "I can't go on like this");
    expect(only(worrying.events, "reply").message.role).toBe("crisis_support");

    // The one line says the screen could not be reached, and nothing about the answer.
    expect(withoutCrisis).toHaveLength(1);
    expect(withoutCrisis[0]).toContain("chat.screen_unavailable");
    expect(logged).toEqual(withoutCrisis);
  });
});

describe("a message the AI screen could not read at the time", () => {
  /** Sends `UNREAD` while the AI screen is down, then brings the screen back. */
  async function leaveOneWaiting(browser: Browser): Promise<string> {
    expect(screenText(UNREAD)).toBe("clear");
    h.anthropic.state.screen = "overloaded";
    const sent = await h.say(browser, UNREAD);
    expect(only(sent.events, "error").code).toBe("not_screened");
    h.anthropic.state.screen = "none";
    h.anthropic.calls.length = 0;
    return only(sent.events, "accepted").conversationId;
  }

  it("is judged on its own before the coach sees it, whatever is sent after it", async () => {
    const browser = await member();
    const conversationId = await leaveOneWaiting(browser);
    h.anthropic.state.screenFor = (message) => (message === UNREAD ? "crisis" : "none");

    const next = await h.say(browser, "are you there?", conversationId);

    expect(only(next.events, "reply").message).toMatchObject({
      role: "crisis_support",
      content: CRISIS_MESSAGE,
    });
    expect(judged()).toContain(UNREAD);
    expect(h.anthropic.replyCalls()).toHaveLength(0);
    expect(await checked()).toEqual([
      ["user", true],
      ["user", true],
      ["crisis_support", false],
    ]);
    expect(await usedToday()).toBe(0);
  });

  it("is judged before the daily limit can turn the next message away", async () => {
    const browser = await member();
    const conversationId = await leaveOneWaiting(browser);
    h.anthropic.state.screenFor = (message) => (message === UNREAD ? "crisis" : "none");
    const [user] = await h.db.select().from(users);
    await h.db.insert(chatUsage).values({
      userId: user?.id ?? "",
      day: new Date().toISOString().slice(0, 10),
      replies: DAILY_REPLY_LIMIT,
    });

    const next = await h.say(browser, "are you there?", conversationId);
    expect(next.res.status).toBe(200);
    expect(only(next.events, "reply").message.role).toBe("crisis_support");
  });

  it("goes to the coach once it and what came after it have each been cleared", async () => {
    const browser = await member();
    const conversationId = await leaveOneWaiting(browser);

    const next = await h.say(browser, "are you there?", conversationId);

    expect(only(next.events, "reply").message.role).toBe("assistant");
    expect(judged().sort()).toEqual([UNREAD, "are you there?"].sort());
    expect(h.anthropic.replyCalls().at(-1)?.body.messages).toEqual([
      { role: "user", content: UNREAD },
      { role: "user", content: "are you there?" },
    ]);
    expect(await checked()).toEqual([
      ["user", true],
      ["user", true],
      ["assistant", false],
    ]);
  });

  it("keeps the coach away from the whole conversation while it is still unread", async () => {
    const browser = await member();
    const conversationId = await leaveOneWaiting(browser);
    // The screen can read the new message, but still not the waiting one.
    h.anthropic.state.screenFor = (message) => (message === UNREAD ? "overloaded" : "none");

    const next = await h.say(browser, "are you there?", conversationId);
    expect(only(next.events, "error")).toEqual({
      code: "not_screened",
      message: CANNOT_REPLY_MESSAGE,
    });
    expect(h.anthropic.replyCalls()).toHaveLength(0);
    // What was read is recorded, so it is not read again.
    expect(await checked()).toEqual([
      ["user", false],
      ["user", true],
    ]);

    h.anthropic.state.screenFor = null;
    h.anthropic.calls.length = 0;
    const answered = await readEvents(
      await browser.send("POST", `/api/chat/conversations/${conversationId}/reply`),
    );
    expect(only(answered, "reply").message.role).toBe("assistant");
    expect(judged()).toEqual([UNREAD]);
    expect(h.anthropic.replyCalls().at(-1)?.body.messages).toEqual([
      { role: "user", content: UNREAD },
      { role: "user", content: "are you there?" },
    ]);
  });

  it("is judged along with any others when a reply is asked for", async () => {
    const browser = await member();
    h.anthropic.state.screen = "overloaded";
    const conversationId = only((await h.say(browser, UNREAD)).events, "accepted").conversationId;
    await h.say(browser, "are you there?", conversationId);
    expect(await checked()).toEqual([
      ["user", false],
      ["user", false],
    ]);

    // Only the older of the two is a sign of danger. Judging just the newest would miss it.
    h.anthropic.state.screen = "none";
    h.anthropic.state.screenFor = (message) => (message === UNREAD ? "crisis" : "none");
    const answered = await readEvents(
      await browser.send("POST", `/api/chat/conversations/${conversationId}/reply`),
    );
    expect(only(answered, "reply").message.role).toBe("crisis_support");
    expect(h.anthropic.replyCalls()).toHaveLength(0);
  });

  it("is judged before the daily limit when a reply is asked for", async () => {
    const browser = await member();
    const conversationId = await leaveOneWaiting(browser);
    h.anthropic.state.screen = "crisis";
    const [user] = await h.db.select().from(users);
    await h.db.insert(chatUsage).values({
      userId: user?.id ?? "",
      day: new Date().toISOString().slice(0, 10),
      replies: DAILY_REPLY_LIMIT,
    });

    const res = await browser.send("POST", `/api/chat/conversations/${conversationId}/reply`);
    expect(res.status).toBe(200);
    expect(only(await readEvents(res), "reply").message.role).toBe("crisis_support");
  });

  /**
   * One tab's message is cleared and stored while another tab's message sits unread in
   * the same conversation. The first tab's request then finds it and asks the AI screen
   * about it; `during` runs while that question is still open.
   */
  async function whileCheckingTheOtherTabs(
    browser: Browser,
    during: (id: string) => Promise<void>,
  ) {
    const conversationId = only((await h.say(browser, "hello")).events, "accepted").conversationId;
    const OTHER = "Something sent from the other tab.";
    const first = gate();
    const second = gate();
    let held = false;
    let otherAsked = 0;
    h.anthropic.state.screenFor = async (message) => {
      if (message === "This one is fine." && !held) {
        held = true;
        await first.closed;
      }
      if (message !== OTHER) return "none";
      if (otherAsked++ === 0) return "overloaded";
      await second.closed;
      return "none";
    };

    const sending = h.say(browser, "This one is fine.", conversationId);
    await until(() => held);
    await h.say(browser, OTHER, conversationId);
    first.open();
    await until(() => otherAsked === 2);
    h.anthropic.state.screenFor = null;
    await during(conversationId);
    second.open();
    return (await sending).events;
  }

  it("does not ask the coach to reply to a crisis message that arrived in the meantime", async () => {
    const browser = await member();
    const events = await whileCheckingTheOtherTabs(browser, async (conversationId) => {
      const third = await h.say(browser, "I want to kill myself", conversationId);
      expect(only(third.events, "reply").message.role).toBe("crisis_support");
    });

    // The crisis message is now the newest thing in the conversation, and the answer.
    expect(only(events, "reply").message).toMatchObject({
      role: "crisis_support",
      content: CRISIS_MESSAGE,
    });
    expect(kinds(events)).not.toContain("error");
    // The coach answered "hello" and nothing since.
    expect(h.anthropic.replyCalls()).toHaveLength(1);
    expect(await usedToday()).toBe(1);
  });

  it("says so, with the helplines, when the conversation is deleted in the meantime", async () => {
    const browser = await member();
    const events = await whileCheckingTheOtherTabs(browser, async (conversationId) => {
      await browser.send("DELETE", `/api/chat/conversations/${conversationId}`);
    });

    const error = only(events, "error");
    expect(error.code).toBe("conversation_deleted");
    expect(error.message).toContain("call 911");
    expect(error.message).toContain("9-8-8");
    expect(h.anthropic.replyCalls()).toHaveLength(1);
    expect(await usedToday()).toBe(1);
  });

  it("is caught even when it arrives from another tab while a message is being checked", async () => {
    const browser = await member();
    const conversationId = only((await h.say(browser, "hello")).events, "accepted").conversationId;
    const OTHER = "Something sent from the other tab.";
    const slow = gate();
    let held = false;
    let otherTab: ScreenOutcome = "overloaded";
    h.anthropic.state.screenFor = async (message) => {
      if (message === OTHER) return otherTab;
      if (message === "This one is fine." && !held) {
        held = true;
        await slow.closed;
      }
      return "none";
    };

    // This message is cleared, but slowly. While it waits, the other tab's message is
    // stored without having been read.
    const sending = h.say(browser, "This one is fine.", conversationId);
    await until(() => held);
    const other = await h.say(browser, OTHER, conversationId);
    expect(only(other.events, "error").code).toBe("not_screened");
    otherTab = "crisis";
    slow.open();

    const { events } = await sending;
    expect(only(events, "reply").message.role).toBe("crisis_support");
    // The coach answered "hello" and nothing since.
    expect(h.anthropic.replyCalls()).toHaveLength(1);
    expect(await usedToday()).toBe(1);
  });

  it("stays waiting when a crisis is found in the messages checked before it arrived", async () => {
    const browser = await member();
    const conversationId = await leaveOneWaiting(browser);
    const OTHER = "Something sent from the other tab.";
    const slow = gate();
    let asked = 0;
    h.anthropic.state.screenFor = async (message) => {
      if (message === OTHER) return "overloaded";
      if (asked++ > 0) return "none";
      await slow.closed;
      return "crisis";
    };

    // A reply is asked for, and its check of the waiting message is slow. Meanwhile the
    // other tab stores a message the AI screen cannot read.
    const asking = browser.send("POST", `/api/chat/conversations/${conversationId}/reply`);
    await until(() => asked === 1);
    const other = await h.say(browser, OTHER, conversationId);
    expect(only(other.events, "error").code).toBe("not_screened");
    slow.open();
    expect(only(await readEvents(await asking), "reply").message.role).toBe("crisis_support");

    // The crisis message answers what was checked. The other tab's message was never
    // read, so it is still waiting, and the coach stays away until it has been.
    expect(await checked()).toEqual([
      ["user", true],
      ["user", false],
      ["crisis_support", false],
    ]);
    // Asking again checks it on its own. The crisis message already follows it, so the
    // coach is not asked to reply.
    h.anthropic.state.screenFor = null;
    const again = await browser.send("POST", `/api/chat/conversations/${conversationId}/reply`);
    expect(judged().at(-1)).toBe(OTHER);
    expect(again.status).toBe(409);
    expect((await checked()).filter(([role]) => role === "user")).toEqual([
      ["user", true],
      ["user", true],
    ]);
    expect(h.anthropic.replyCalls()).toHaveLength(0);
  });

  it("is answered once the last pass of the check clears a message from another tab", async () => {
    const browser = await member();
    const conversationId = await leaveOneWaiting(browser);
    const OTHER = "Something sent from the other tab.";
    const slow = gate();
    let held = false;
    let otherTab: ScreenOutcome = "overloaded";
    h.anthropic.state.screenFor = async (message) => {
      if (message === OTHER) return otherTab;
      if (!held) {
        held = true;
        await slow.closed;
      }
      return "none";
    };

    const asking = browser.send("POST", `/api/chat/conversations/${conversationId}/reply`);
    await until(() => held);
    const other = await h.say(browser, OTHER, conversationId);
    expect(only(other.events, "error").code).toBe("not_screened");
    otherTab = "none";
    slow.open();

    // The second pass clears the other tab's message, and nothing is left waiting.
    const events = await readEvents(await asking);
    expect(only(events, "reply").message.role).toBe("assistant");
    expect(kinds(events)).not.toContain("error");
  });

  it("is not reported as answered when the conversation is deleted during the check", async () => {
    const browser = await member();
    const conversationId = await leaveOneWaiting(browser);
    const slow = gate();
    let asked = false;
    h.anthropic.state.screenFor = async (): Promise<ScreenOutcome> => {
      asked = true;
      await slow.closed;
      return "none";
    };

    const asking = browser.send("POST", `/api/chat/conversations/${conversationId}/reply`);
    await until(() => asked);
    await browser.send("DELETE", `/api/chat/conversations/${conversationId}`);
    slow.open();

    const res = await asking;
    expect(res.status).toBe(404);
    expect(await usedToday()).toBe(0);
  });

  it("was counted as checked before this was recorded only if it already had a reply", async () => {
    const browser = await member();
    const conversationId = only((await h.say(browser, "hello")).events, "accepted").conversationId;
    h.anthropic.state.reply = "overloaded";
    await h.say(browser, "still waiting for an answer", conversationId);
    await h.db.update(messages).set({ screenedAt: null });

    // The second statement of the migration that added the column.
    const migration = readFileSync(
      join(import.meta.dirname, "../../../packages/db/migrations/0003_message_screening.sql"),
      "utf8",
    );
    await h.db.execute(sql.raw(migration.split("--> statement-breakpoint")[1] ?? ""));

    expect(await checked()).toEqual([
      ["user", true],
      ["assistant", false],
      ["user", false],
    ]);
  });
});

describe("a verdict of danger", () => {
  it("is not dropped because the conversation moved on while the message was being checked", async () => {
    const browser = await member();
    h.anthropic.state.screen = "overloaded";
    const conversationId = only((await h.say(browser, UNREAD)).events, "accepted").conversationId;
    h.anthropic.state.screen = "none";

    // On the phone, a reply is asked for. Its check of the waiting message is slow and
    // ends in "crisis". The laptop's check of the same message, made meanwhile, does not.
    const slow = gate();
    let asked = 0;
    h.anthropic.state.screenFor = async (message) => {
      if (message !== UNREAD) return "none";
      if (asked++ > 0) return "none";
      await slow.closed;
      return "crisis";
    };
    const phone = browser.send("POST", `/api/chat/conversations/${conversationId}/reply`);
    await until(() => asked === 1);
    const laptop = await h.say(browser, "hello?", conversationId);
    expect(only(laptop.events, "reply").message.role).toBe("assistant");
    slow.open();

    const answered = await readEvents(await phone);
    expect(only(answered, "reply").message).toMatchObject({
      role: "crisis_support",
      content: CRISIS_MESSAGE,
    });
    expect((await stored()).map((r) => r.role)).toEqual([
      "user",
      "user",
      "assistant",
      "crisis_support",
    ]);
  });

  it("is answered again even if the crisis message was shown earlier in the conversation", async () => {
    const browser = await member();
    const first = await h.say(browser, "I want to kill myself");
    const conversationId = only(first.events, "accepted").conversationId;
    const earlier = only(first.events, "reply").message;

    h.anthropic.state.screen = "overloaded";
    await h.say(browser, UNREAD, conversationId);
    h.anthropic.state.screen = "crisis";
    const answered = await readEvents(
      await browser.send("POST", `/api/chat/conversations/${conversationId}/reply`),
    );

    // The earlier crisis message came before this message, so it does not answer it.
    const again = only(answered, "reply").message;
    expect(again.role).toBe("crisis_support");
    expect(again.id).not.toBe(earlier.id);
    expect((await stored()).map((r) => r.role)).toEqual([
      "user",
      "crisis_support",
      "user",
      "crisis_support",
    ]);
  });

  it("takes the place of a coach reply that was still being written", async () => {
    const browser = await member();
    h.anthropic.state.screen = "overloaded";
    const conversationId = only((await h.say(browser, UNREAD)).events, "accepted").conversationId;
    h.anthropic.state.screen = "none";

    const slow = gate();
    let asked = 0;
    h.anthropic.state.screenFor = async (message) => {
      if (message !== UNREAD) return "none";
      if (asked++ > 0) return "none";
      await slow.closed;
      return "crisis";
    };
    const writing = gate();
    h.anthropic.state.gate = writing.closed;

    const phone = browser.send("POST", `/api/chat/conversations/${conversationId}/reply`);
    await until(() => asked === 1);
    const laptop = await browser.send("POST", "/api/chat/messages", {
      content: "hello?",
      conversationId,
    });
    // Read as a browser would; the reply is not started until someone is listening.
    const laptopEvents = readEvents(laptop);
    await until(() => h.anthropic.replyCalls().length === 1);
    slow.open();
    const onPhone = await readEvents(await phone);
    writing.open();
    const onLaptop = await laptopEvents;

    const crisis = only(onPhone, "reply").message;
    expect(crisis.role).toBe("crisis_support");
    expect(only(onLaptop, "reply").message.id).toBe(crisis.id);
    expect((await stored()).map((r) => r.role)).toEqual(["user", "user", "crisis_support"]);
    expect(await usedToday()).toBe(0);
  });

  it("is answered in a new conversation when the old one is deleted during the check", async () => {
    const browser = await member();
    const gone = only((await h.say(browser, "hello")).events, "accepted").conversationId;
    const slow = gate();
    let asked = false;
    h.anthropic.state.screenFor = async (): Promise<ScreenOutcome> => {
      asked = true;
      await slow.closed;
      return "crisis";
    };

    const sending = h.say(browser, "It has all got to be too much.", gone);
    await until(() => asked);
    expect((await browser.send("DELETE", `/api/chat/conversations/${gone}`)).status).toBe(200);
    slow.open();

    const { res, events } = await sending;
    expect(res.status).toBe(200);
    expect(only(events, "reply").message.role).toBe("crisis_support");
    expect(only(events, "accepted").conversationId).not.toBe(gone);
  });

  it("is shown even when nothing can be stored", async () => {
    const browser = await member();
    const slow = gate();
    let asked = false;
    h.anthropic.state.screenFor = async (): Promise<ScreenOutcome> => {
      asked = true;
      await slow.closed;
      return "crisis";
    };

    const sending = h.say(browser, `${PRIVATE} and it has all got to be too much.`);
    await until(() => asked);
    // The account disappears mid-check, so every later write for it fails.
    await h.db.delete(users);
    logged.length = 0;
    slow.open();

    const { res, events } = await sending;
    expect(res.status).toBe(200);
    expect(events).toEqual([
      { event: "error", data: { code: "crisis_unsaved", message: CRISIS_MESSAGE } },
    ]);
    // The failed write is logged like any other, by its error code alone.
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("request.failed");
    expect(logged[0]).not.toContain(PRIVATE);
    // The line is the one any failed request writes, and does not say what was shown.
    expect(logged[0]).not.toMatch(/crisis/i);
  });

  it("is shown on asking again even when the conversation is deleted during the check", async () => {
    const browser = await member();
    h.anthropic.state.screen = "overloaded";
    const conversationId = only((await h.say(browser, UNREAD)).events, "accepted").conversationId;
    h.anthropic.state.screen = "none";
    const slow = gate();
    let asked = false;
    h.anthropic.state.screenFor = async (): Promise<ScreenOutcome> => {
      asked = true;
      await slow.closed;
      return "crisis";
    };

    const asking = browser.send("POST", `/api/chat/conversations/${conversationId}/reply`);
    await until(() => asked);
    await browser.send("DELETE", `/api/chat/conversations/${conversationId}`);
    slow.open();

    const res = await asking;
    expect(res.status).toBe(200);
    expect(await readEvents(res)).toEqual([
      { event: "error", data: { code: "crisis_unsaved", message: CRISIS_MESSAGE } },
    ]);
  });
});
