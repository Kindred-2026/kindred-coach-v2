import { chatUsage, conversations, type Db, type Message, messages } from "@kindred/db";
import { and, asc, count, desc, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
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

/**
 * True for a message from the person that the safety check has not finished with: it
 * has neither been cleared for the coach nor answered with the crisis message. While
 * a conversation holds one, the coach is not asked to reply to it.
 */
export function isWaiting(row: Pick<Message, "role" | "screenedAt">): boolean {
  return row.role === "user" && row.screenedAt === null;
}

/** The few turns before position `index`, oldest first, as context for the safety screen. */
export function turnsBefore(rows: readonly Message[], index: number): ScreenTurn[] {
  return rows
    .slice(Math.max(0, index - 6), index)
    .map((row) => ({ role: row.role as MessageRole, content: row.content }));
}

/** Records that the safety check has cleared these messages for the coach. */
export async function markCleared(db: Db, userId: string, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  await db
    .update(messages)
    .set({ screenedAt: sql`now()` })
    .where(
      and(eq(messages.userId, userId), inArray(messages.id, [...ids]), isNull(messages.screenedAt)),
    );
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Records that the safety check has been through these messages, which the crisis
 * message answers. Only these: a message another tab stored while the check was
 * running was never looked at, so it stays waiting and is checked on its own later.
 */
async function markAnswered(
  tx: Tx,
  userId: string,
  conversationId: string,
  checked: readonly string[],
): Promise<void> {
  if (checked.length === 0) return;
  await tx
    .update(messages)
    .set({ screenedAt: sql`now()` })
    .where(
      and(
        eq(messages.userId, userId),
        eq(messages.conversationId, conversationId),
        eq(messages.role, "user"),
        inArray(messages.id, [...checked]),
        isNull(messages.screenedAt),
      ),
    );
}

/**
 * Adds the app's fixed crisis message to a conversation, as the answer to `checked`:
 * the messages that were waiting and have now been through the safety check.
 */
async function addCrisisMessage(
  tx: Tx,
  userId: string,
  conversationId: string,
  checked: readonly string[],
): Promise<Message> {
  // A separate statement from the message it answers, so its time-ordered id is certain to sort after it.
  const [row] = await tx
    .insert(messages)
    .values({ conversationId, userId, role: "crisis_support", content: CRISIS_MESSAGE })
    .returning();
  if (!row) throw new Error("Could not store the crisis message");
  await markAnswered(tx, userId, conversationId, checked);
  return row;
}

/**
 * Stores what the person wrote, starting a conversation if this is its first message
 * or if the conversation it was meant for has gone (deleted in another tab while the
 * message was being checked).
 *
 * `check` is what the safety check made of it:
 * - "clear": the coach may be shown it.
 * - "crisis": the app's fixed crisis message is stored straight after it as the reply.
 * - "waiting": the check could not be finished. The coach is not asked to reply to
 *   the conversation until it has been.
 */
export async function storeUserMessage(
  db: Db,
  input: {
    userId: string;
    conversationId: string | null;
    content: string;
    check: "clear" | "crisis" | "waiting";
    /**
     * For "crisis": the earlier messages that were waiting and went through the check
     * with this one. The crisis message answers them too.
     */
    checked?: readonly string[];
    /**
     * For "crisis": the new message was not reached by the check, so it is stored as
     * still waiting. The crisis message still answers the messages in `checked`.
     */
    unchecked?: boolean;
  },
) {
  return db.transaction(async (tx) => {
    let conversationId: string | null = null;
    if (input.conversationId !== null) {
      // Also holds other writers to this conversation until this one is done.
      const [kept] = await tx
        .update(conversations)
        .set({ updatedAt: sql`now()` })
        .where(
          and(eq(conversations.id, input.conversationId), eq(conversations.userId, input.userId)),
        )
        .returning({ id: conversations.id });
      conversationId = kept?.id ?? null;
    }
    if (conversationId === null) {
      const [created] = await tx
        .insert(conversations)
        .values({ userId: input.userId })
        .returning({ id: conversations.id });
      if (!created) throw new Error("Could not start a conversation");
      conversationId = created.id;
    }

    const [userMessage] = await tx
      .insert(messages)
      .values({
        conversationId,
        userId: input.userId,
        role: "user",
        content: input.content,
        screenedAt: input.check === "waiting" || input.unchecked ? null : sql`now()`,
      })
      .returning();
    if (!userMessage) throw new Error("Could not store the message");

    const crisisMessage =
      input.check === "crisis"
        ? await addCrisisMessage(tx, input.userId, conversationId, input.checked ?? [])
        : null;
    return { conversationId, userMessage, crisisMessage };
  });
}

/**
 * Stores the crisis message as the answer to messages that were already in the
 * conversation, the newest of which is `newestChecked`. Unlike a coach reply it is
 * never dropped because the conversation has moved on: it is added at the end. The
 * one exception is when a crisis message has been stored since those messages, which
 * already answers them.
 *
 * Returns null when the conversation no longer exists.
 */
export async function storeCrisisAnswer(
  db: Db,
  input: {
    userId: string;
    conversationId: string;
    /** Every message the check went through. The newest of them is `newestChecked`. */
    checked: readonly string[];
    newestChecked: string;
  },
): Promise<Message | null> {
  return db.transaction(async (tx) => {
    const [conversation] = await tx
      .update(conversations)
      .set({ updatedAt: sql`now()` })
      .where(
        and(eq(conversations.id, input.conversationId), eq(conversations.userId, input.userId)),
      )
      .returning({ id: conversations.id });
    if (!conversation) return null;

    const [shown] = await tx
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, input.conversationId),
          eq(messages.role, "crisis_support"),
          gt(messages.id, input.newestChecked),
        ),
      )
      .orderBy(desc(messages.id))
      .limit(1);
    if (shown) {
      // Already answered by that crisis message, which may have been stored for other
      // messages than these. These have been through the check all the same.
      await markAnswered(tx, input.userId, input.conversationId, input.checked);
      return shown;
    }
    return addCrisisMessage(tx, input.userId, input.conversationId, input.checked);
  });
}

/** What became of a coach reply that was ready to be stored. */
export type Answer =
  /** It was stored. */
  | { kind: "stored"; message: Message }
  /**
   * The message had already been answered: a second "ask again" finished first, or the
   * crisis message was stored in the meantime. That answer is the one to show.
   */
  | { kind: "existing"; message: Message }
  /**
   * The person has written again since. This answer never saw that newer message, so
   * it is dropped; the answer to the newer message covers both.
   */
  | { kind: "superseded" };

/**
 * Stores the coach's reply to the message `answering`, unless the conversation has
 * moved on in the meantime. One conversation is answered by one request at a time.
 */
export async function storeReply(
  db: Db,
  input: { userId: string; conversationId: string; answering: string; reply: CoachReply },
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

    const [stored] = await tx
      .insert(messages)
      .values({
        conversationId: input.conversationId,
        userId: input.userId,
        role: "assistant",
        content: input.reply.text,
        model: input.reply.model,
        stopReason: input.reply.stopReason,
        inputTokens: input.reply.inputTokens,
        outputTokens: input.reply.outputTokens,
      })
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

/** Whether the coach may be asked to reply to a conversation as it stands. */
export type CoachTurn =
  /** Yes: with this history, in answer to this message (the newest one). */
  | { kind: "ask"; history: ModelMessage[]; answering: Message }
  /** No: a message in it is still waiting on the safety check. */
  | { kind: "waiting" }
  /**
   * No: there is nothing to answer. The newest row is already a reply (`by`), or the
   * conversation is empty because it was deleted.
   */
  | { kind: "answered"; by: Message | null };

/**
 * Decides whether the coach may be asked, and with what. Every request to the coach
 * is built through here, so a message still waiting on the safety check cannot be
 * shown to it, and it is never asked to reply to its own reply.
 */
export function coachTurn(rows: readonly Message[]): CoachTurn {
  if (rows.some(isWaiting)) return { kind: "waiting" };
  const newest = rows.at(-1);
  if (newest === undefined || newest.role !== "user")
    return { kind: "answered", by: newest ?? null };
  return { kind: "ask", history: modelWindow(rows), answering: newest };
}
