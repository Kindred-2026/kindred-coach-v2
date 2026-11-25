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
import { describeError } from "../src/worker/log.ts";
import { ANTHROPIC_API_KEY } from "./fake-anthropic.ts";
import { type Browser, createHarness, type Harness, readEvents } from "./harness.ts";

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

  it.each(["overloaded", "nonsense", "refusal"] as const)(
    "shows it for worrying words when the AI screen fails (%s)",
    async (failure) => {
      const browser = await member();
      h.anthropic.state.screen = failure;
      const { events } = await h.say(browser, "I can't go on like this");
      expect(only(events, "reply").message.role).toBe("crisis_support");
      expect(h.anthropic.replyCalls()).toHaveLength(0);
    },
  );

  it.each(["overloaded", "nonsense", "refusal"] as const)(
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
      expect((await stored()).map((r) => r.role)).toEqual(["user"]);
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
    const answered = await readEvents(await browser.send("POST", path));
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
  });
});
