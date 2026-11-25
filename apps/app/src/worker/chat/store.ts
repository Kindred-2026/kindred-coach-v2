import { chatUsage, conversations, type Db, type Message, messages } from "@kindred/db";
import { and, asc, count, desc, eq, gt, lt, sql } from "drizzle-orm";
import { type ChatMessage, DAILY_REPLY_LIMIT, type MessageRole } from "../../shared/chat.ts";
import { CRISIS_MESSAGE } from "../../shared/crisis.ts";
import type { CoachReply, ModelMessage } from "./model.ts";
import type { ScreenTurn } from "./prompt.ts";

/*
 * Every query here takes the signed-in person's id and filters by it. A conversation
 * id from the request is never trusted on its own.
 */

const UTC_TODAY = sql<string>`(now() at time zone 'utc')::date`;

export function toChatMessage(row: Message): ChatMessage {
  return {
    id: row.id,
    role: row.role as MessageRole,
    content: row.content,
    createdAt: row.createdAt.toISOString(),
    truncated: row.stopReason === "max_tokens",
  };
}

export async function findConversation(db: Db, userId: string, id: string) {
  const [row] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.id, id), eq(conversations.userId, userId)));
  return row ?? null;
}

export function listConversations(db: Db, userId: string) {
  return db
    .select({
      id: conversations.id,
      createdAt: conversations.createdAt,
      updatedAt: conversations.updatedAt,
      messageCount: count(messages.id),
    })
    .from(conversations)
    .leftJoin(messages, eq(messages.conversationId, conversations.id))
    .where(eq(conversations.userId, userId))
    .groupBy(conversations.id)
    .orderBy(desc(conversations.updatedAt), desc(conversations.id))
    .limit(100);
}

export function listMessages(db: Db, userId: string, conversationId: string) {
  return db
    .select()
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), eq(messages.userId, userId)))
    .orderBy(asc(messages.id));
}

export async function countMessages(db: Db, userId: string, conversationId: string) {
  const [row] = await db
    .select({ total: count() })
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), eq(messages.userId, userId)));
  return row?.total ?? 0;
}

/** The last few turns, oldest first, as context for the safety screen. */
export async function recentTurns(
  db: Db,
  userId: string,
  conversationId: string,
): Promise<ScreenTurn[]> {
  const rows = await db
    .select({ role: messages.role, content: messages.content })
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), eq(messages.userId, userId)))
    .orderBy(desc(messages.id))
    .limit(6);
  return rows.reverse().map((row) => ({ role: row.role as MessageRole, content: row.content }));
}

/**
 * Stores what the person wrote, starting a conversation if this is its first message.
 * With `crisis`, the app's fixed crisis message is stored straight after it as the reply.
 */
export async function storeUserMessage(
  db: Db,
  input: { userId: string; conversationId: string | null; content: string; crisis: boolean },
) {
  return db.transaction(async (tx) => {
    let conversationId = input.conversationId;
    if (conversationId === null) {
      const [created] = await tx
        .insert(conversations)
        .values({ userId: input.userId })
        .returning({ id: conversations.id });
      if (!created) throw new Error("Could not start a conversation");
      conversationId = created.id;
    } else {
      await tx
        .update(conversations)
        .set({ updatedAt: sql`now()` })
        .where(and(eq(conversations.id, conversationId), eq(conversations.userId, input.userId)));
    }

    const [userMessage] = await tx
      .insert(messages)
      .values({ conversationId, userId: input.userId, role: "user", content: input.content })
      .returning();
    if (!userMessage) throw new Error("Could not store the message");

    let crisisMessage: Message | null = null;
    if (input.crisis) {
      // A separate statement, so its time-ordered id is certain to sort after the message it answers.
      const [row] = await tx
        .insert(messages)
        .values({
          conversationId,
          userId: input.userId,
          role: "crisis_support",
          content: CRISIS_MESSAGE,
        })
        .returning();
      if (!row) throw new Error("Could not store the crisis message");
      crisisMessage = row;
    }
    return { conversationId, userMessage, crisisMessage };
  });
}

/** What became of an answer that was ready to be stored. */
export type Answer =
  /** It was stored. */
  | { kind: "stored"; message: Message }
  /** The message had already been answered (a second "ask again" finished first). */
  | { kind: "existing"; message: Message }
  /**
   * The person has written again since. This answer never saw that newer message, so
   * it is dropped; the answer to the newer message covers both.
   */
  | { kind: "superseded" };

type NewAnswer =
  | { role: "assistant"; reply: CoachReply }
  /** The app's fixed crisis message. */
  | { role: "crisis_support" };

/**
 * Stores an answer to the message `answering`, unless the conversation has moved on
 * in the meantime. One conversation is answered by one request at a time.
 */
export async function storeAnswer(
  db: Db,
  input: { userId: string; conversationId: string; answering: string; answer: NewAnswer },
): Promise<Answer> {
  return db.transaction(async (tx) => {
    // Holds other writers to this conversation until this one is done.
    const [conversation] = await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(
        and(eq(conversations.id, input.conversationId), eq(conversations.userId, input.userId)),
      )
      .for("update");
    if (!conversation) throw new Error("The conversation no longer exists");

    // Ids are time-ordered, so these are the messages added after the one being answered.
    const later = await tx
      .select()
      .from(messages)
      .where(
        and(eq(messages.conversationId, input.conversationId), gt(messages.id, input.answering)),
      )
      .orderBy(asc(messages.id));
    const answered = later.find((row) => row.role !== "user");
    if (answered) return { kind: "existing", message: answered };
    if (later.length > 0) return { kind: "superseded" };

    const values =
      input.answer.role === "assistant"
        ? {
            role: "assistant",
            content: input.answer.reply.text,
            model: input.answer.reply.model,
            stopReason: input.answer.reply.stopReason,
            inputTokens: input.answer.reply.inputTokens,
            outputTokens: input.answer.reply.outputTokens,
          }
        : { role: "crisis_support", content: CRISIS_MESSAGE };
    const [stored] = await tx
      .insert(messages)
      .values({ conversationId: input.conversationId, userId: input.userId, ...values })
      .returning();
    if (!stored) throw new Error("Could not store the answer");
    await tx
      .update(conversations)
      .set({ updatedAt: sql`now()` })
      .where(eq(conversations.id, input.conversationId));
    return { kind: "stored", message: stored };
  });
}

export async function deleteConversation(db: Db, userId: string, id: string): Promise<boolean> {
  const removed = await db
    .delete(conversations)
    .where(and(eq(conversations.id, id), eq(conversations.userId, userId)))
    .returning({ id: conversations.id });
  return removed.length > 0;
}

/**
 * Takes one reply from today's allowance. Returns the day it was taken from, or null
 * when the allowance is used up. One statement, so two requests at once cannot both
 * take the last one.
 */
export async function reserveReply(db: Db, userId: string): Promise<string | null> {
  const [row] = await db
    .insert(chatUsage)
    .values({ userId, day: UTC_TODAY, replies: 1 })
    .onConflictDoUpdate({
      target: [chatUsage.userId, chatUsage.day],
      set: { replies: sql`${chatUsage.replies} + 1` },
      setWhere: lt(chatUsage.replies, DAILY_REPLY_LIMIT),
    })
    .returning({ day: chatUsage.day });
  return row?.day ?? null;
}

/** Gives a reply back to the allowance when no reply was produced. */
export async function refundReply(db: Db, userId: string, day: string): Promise<void> {
  await db
    .update(chatUsage)
    .set({ replies: sql`greatest(${chatUsage.replies} - 1, 0)` })
    .where(and(eq(chatUsage.userId, userId), eq(chatUsage.day, day)));
}

// The model is sent at most this many recent messages...
const WINDOW = 40;
// ...and the cut-off moves only every this many messages. Sending the same opening
// turns request after request lets the model provider reuse its work on them.
const WINDOW_STEP = 20;
// A ceiling on the text sent, whatever the message count.
const WINDOW_MAX_CHARS = 80_000;

/**
 * Turns stored messages (oldest first) into what the model is sent: the recent part
 * of the conversation, starting on something the person said. The app's crisis
 * message is passed as an earlier reply, which is what it was.
 */
export function modelWindow(rows: readonly Pick<Message, "role" | "content">[]): ModelMessage[] {
  let start =
    rows.length <= WINDOW ? 0 : Math.floor((rows.length - WINDOW) / WINDOW_STEP) * WINDOW_STEP;

  let chars = 0;
  for (let i = start; i < rows.length; i++) chars += rows[i]?.content.length ?? 0;
  while (chars > WINDOW_MAX_CHARS && start < rows.length - 1) {
    chars -= rows[start]?.content.length ?? 0;
    start++;
  }
  // A conversation sent to the model must open with the person, not with a reply.
  while (start < rows.length - 1 && rows[start]?.role !== "user") start++;

  return rows.slice(start).map((row) => ({
    role: row.role === "user" ? "user" : "assistant",
    content: row.content,
  }));
}
