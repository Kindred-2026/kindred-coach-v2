import { zValidator } from "@hono/zod-validator";
import type { Message } from "@kindred/db";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import {
  type ChatEvent,
  DAILY_REPLY_LIMIT,
  MAX_CONVERSATION_MESSAGES,
  MAX_MESSAGE_CHARS,
} from "../../shared/chat.ts";
import { CANNOT_REPLY_MESSAGE, CRISIS_MESSAGE, HELPLINES_IN_BRIEF } from "../../shared/crisis.ts";
import { storable } from "../../shared/text.ts";
import {
  classifyRisk,
  createModelClient,
  describeModelError,
  type ModelClient,
  type ModelMessage,
  ReplyDeclinedError,
  streamCoachReply,
} from "../chat/model.ts";
import { coachSystemPrompt, type ScreenTurn } from "../chat/prompt.ts";
import { assessAll } from "../chat/safety.ts";
import {
  type Answer,
  coachTurn,
  countMessages,
  deleteConversation,
  findConversation,
  isWaiting,
  listConversations,
  listMessages,
  markCleared,
  refundReply,
  reserveReply,
  storeCrisisAnswer,
  storeReply,
  storeUserMessage,
  toChatMessage,
  turnsBefore,
} from "../chat/store.ts";
import { withDb } from "../db.ts";
import type { AppContext, AppEnv } from "../env.ts";
import { errorResponse, logRequestFailure } from "../errors.ts";
import { describeError, log } from "../log.ts";
import { requireOnboarded } from "../middleware/require-onboarded.ts";

export interface ChatOptions {
  requireUser: MiddlewareHandler<AppEnv>;
  /** The network. Tests replace it; production passes the real `fetch`. */
  fetch: typeof fetch;
}

const newMessage = z.object({
  content: z.string().transform(storable).pipe(z.string().trim().min(1).max(MAX_MESSAGE_CHARS)),
  /** Left out for the first message of a new conversation. */
  conversationId: z.uuid().optional(),
});
const conversationParam = z.object({ id: z.uuid() });

type Send = <E extends ChatEvent["event"]>(
  event: E,
  data: Extract<ChatEvent, { event: E }>["data"],
) => Promise<void>;

/**
 * Answers with a stream of events (see `ChatEvent`). The work carries on if the
 * browser goes away part-way, so a reply that was being written is still saved and is
 * there when the person comes back. Cloudflare allows about 30 seconds for that; a
 * reply that needs longer is lost, and the person can ask for it again.
 */
function eventStream(c: AppContext, run: (send: Send) => Promise<void>): Response {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  let listening = true;

  const send: Send = async (event, data) => {
    if (!listening) return;
    try {
      await writer.write(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
    } catch {
      listening = false;
    }
  };

  const work = run(send)
    .catch((err) => {
      log.error("chat.stream_failed", {
        requestId: c.var.requestId,
        errorName: describeError(err).errorName,
      });
    })
    .finally(() => writer.close().catch(() => undefined));

  try {
    c.executionCtx.waitUntil(work);
  } catch {
    // Only the Workers runtime has an execution context; elsewhere the work simply runs.
  }

  return new Response(readable, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

const notFound = (c: Context) =>
  errorResponse(c, 404, "not_found", "That conversation doesn't exist.");

/** What the safety check made of a conversation's waiting messages. */
type Cleared =
  /** Nothing is waiting any more. `rows` is the conversation as it now stands. */
  | { outcome: "clear"; rows: Message[] }
  /** The crisis message is the answer. Null if it could not be stored. */
  | { outcome: "crisis"; message: Message | null }
  /** At least one message could not be read, so the coach must not be asked. */
  | { outcome: "unscreened" };

export function chatRoutes(options: ChatOptions) {
  const modelClient = (c: AppContext) => createModelClient(c.env.ANTHROPIC_API_KEY, options.fetch);

  const dailyLimit = (c: AppContext) =>
    errorResponse(
      c,
      429,
      "daily_limit",
      `You've reached today's limit of ${DAILY_REPLY_LIMIT} replies. It resets at midnight UTC. ${HELPLINES_IN_BRIEF}`,
    );

  const notScreened = (send: Send) =>
    send("error", { code: "not_screened", message: CANNOT_REPLY_MESSAGE });

  /**
   * Shows the crisis message. When it could not be stored (the database failed, or the
   * conversation was deleted while the message was being checked) it is shown all the
   * same: a verdict of danger is never answered with an error.
   */
  const showCrisis = (send: Send, message: Message | null) =>
    message === null
      ? send("error", { code: "crisis_unsaved", message: CRISIS_MESSAGE })
      : send("reply", { message: toChatMessage(message) });

  /**
   * Runs the safety check on every message in a conversation that is still waiting for
   * it, and records the result. The coach may be asked only when this says "clear".
   *
   * A message waits when the AI screen could not be reached at the time it was sent.
   * It is checked here on its own, exactly as a new message would be, however many
   * messages have been sent since.
   */
  async function clearWaiting(
    c: AppContext,
    client: ModelClient,
    conversationId: string,
  ): Promise<Cleared> {
    const user = c.var.user;
    const db = await c.var.db();
    // Checked twice at most: the second pass is for a message that arrived during the
    // first. The conversation is read once more after the second, so that a pass which
    // cleared everything is reported as clear.
    for (let pass = 0; ; pass++) {
      const rows = await listMessages(db, user.id, conversationId);
      const waiting = rows.flatMap((row, index) => (isWaiting(row) ? [{ row, index }] : []));
      const newest = waiting.at(-1);
      if (newest === undefined) return { outcome: "clear", rows };
      if (pass === 2) return { outcome: "unscreened" };

      const check = await assessAll(
        waiting,
        (item) => item.row.content,
        (item, hurry) =>
          classifyRisk(client, turnsBefore(rows, item.index), item.row.content, hurry),
      );
      if (check.outcome === "crisis") {
        // Only the messages actually assessed are answered; the rest stay waiting.
        const checked = check.checked.map((item) => item.row.id);
        const newestChecked = check.checked.at(-1)?.row.id ?? newest.row.id;
        const message = await storeCrisisAnswer(db, {
          userId: user.id,
          conversationId,
          checked,
          newestChecked,
        }).catch((err: unknown) => {
          logRequestFailure(c, err);
          return null;
        });
        return { outcome: "crisis", message };
      }
      await markCleared(
        db,
        user.id,
        check.cleared.map((item) => item.row.id),
      );
      if (check.outcome === "unscreened") return { outcome: "unscreened" };
    }
  }

  /** Tells the person what became of a reply once it has been through the database. */
  async function report(send: Send, answer: Answer): Promise<void> {
    if (answer.kind === "superseded") {
      await send("error", {
        code: "superseded",
        message:
          "You sent another message before this reply was finished. Kindred is answering that one.",
      });
      return;
    }
    await send("reply", { message: toChatMessage(answer.message) });
  }

  /**
   * Asks the coach model for a reply to the conversation as it stands and stores it.
   * Runs after the HTTP response has started, so it opens its own database connection.
   * `history` and `answering` must come from `coachTurn`, which refuses a conversation
   * with a message still waiting on the safety check.
   */
  async function writeReply(
    c: AppContext,
    send: Send,
    input: {
      client: ModelClient;
      conversationId: string;
      /** The newest message: the one this reply answers. */
      answering: string;
      history: ModelMessage[];
      /** The day the reply was taken from the allowance, to give it back if none is stored. */
      reservedOn: string;
    },
  ): Promise<void> {
    const user = c.var.user;
    const connection = c.env.HYPERDRIVE.connectionString;
    const started = Date.now();
    const refund = () =>
      withDb(connection, (db) => refundReply(db, user.id, input.reservedOn)).catch(() => undefined);
    try {
      const reply = await streamCoachReply(
        input.client,
        { system: coachSystemPrompt(user), messages: input.history },
        (text) => send("delta", { text }),
      );
      const answer = await withDb(connection, (db) =>
        storeReply(db, {
          userId: user.id,
          conversationId: input.conversationId,
          answering: input.answering,
          reply,
        }),
      );
      // Only a reply that was actually stored counts against the day's allowance.
      if (answer.kind !== "stored") await refund();
      log.info("chat.reply", {
        requestId: c.var.requestId,
        userId: user.id,
        outcome: answer.kind,
        model: reply.model,
        stopReason: reply.stopReason,
        inputTokens: reply.inputTokens,
        outputTokens: reply.outputTokens,
        ms: Date.now() - started,
      });
      await report(send, answer);
    } catch (err) {
      await refund();
      // Whatever went wrong, no reply is coming, so the helplines go with the news. The
      // AI screen can miss things, and the coach's own instructions cannot help here.
      if (err instanceof ReplyDeclinedError) {
        // Without the person's id: that the model refused what someone wrote says
        // something about what they wrote.
        log.warn("chat.reply_declined", { requestId: c.var.requestId });
        await send("error", {
          code: "declined",
          message: `Kindred couldn't answer that one. Try putting it another way. ${HELPLINES_IN_BRIEF}`,
        });
        return;
      }
      // Never the error's own message: a provider error can quote what the person wrote.
      log.error("chat.reply_failed", {
        requestId: c.var.requestId,
        userId: user.id,
        ...describeModelError(err),
      });
      await send("error", {
        code: "reply_failed",
        message: `Kindred couldn't reply just now. Your message is saved. Try again in a moment. ${HELPLINES_IN_BRIEF}`,
      });
    }
  }

  return (
    new Hono<AppEnv>()
      .use(options.requireUser, requireOnboarded)

      .get("/conversations", async (c) => {
        const db = await c.var.db();
        const rows = await listConversations(db, c.var.user.id);
        return c.json({
          conversations: rows.map((row) => ({
            id: row.id,
            createdAt: row.createdAt.toISOString(),
            updatedAt: row.updatedAt.toISOString(),
            messageCount: row.messageCount,
          })),
        });
      })

      .get(
        "/conversations/:id",
        zValidator("param", conversationParam, (result, c) => {
          if (!result.success) return notFound(c);
        }),
        async (c) => {
          const db = await c.var.db();
          const { id } = c.req.valid("param");
          const conversation = await findConversation(db, c.var.user.id, id);
          if (!conversation) return notFound(c);
          const rows = await listMessages(db, c.var.user.id, id);
          return c.json({
            conversation: { id: conversation.id, createdAt: conversation.createdAt.toISOString() },
            messages: rows.map(toChatMessage),
          });
        },
      )

      .delete(
        "/conversations/:id",
        zValidator("param", conversationParam, (result, c) => {
          if (!result.success) return notFound(c);
        }),
        async (c) => {
          const db = await c.var.db();
          const removed = await deleteConversation(db, c.var.user.id, c.req.valid("param").id);
          if (!removed) return notFound(c);
          log.info("chat.conversation_deleted", {
            requestId: c.var.requestId,
            userId: c.var.user.id,
          });
          return c.json({ ok: true });
        },
      )

      // Send a message. The answer is a stream of events, not JSON.
      .post(
        "/messages",
        zValidator("json", newMessage, (result, c) => {
          if (!result.success) {
            return errorResponse(
              c,
              400,
              "invalid_request",
              `Write a message of up to ${MAX_MESSAGE_CHARS} characters. ${HELPLINES_IN_BRIEF}`,
            );
          }
        }),
        async (c) => {
          const { content, conversationId } = c.req.valid("json");
          const user = c.var.user;
          const db = await c.var.db();

          // A conversation that is not this person's, or was deleted in another tab, is
          // not an error: the message starts a new conversation. Turning it away would
          // put a rejection in front of the safety check.
          const existing =
            conversationId === undefined
              ? null
              : await findConversation(db, user.id, conversationId);
          const existingId = existing?.id ?? null;

          // Safety comes first: before the daily limit, and before anything else that
          // could turn the message away. The check covers the new message and any
          // earlier one in the conversation that is still waiting for it, each judged
          // on its own. Nothing is shown to the coach until all of them have passed.
          const client = modelClient(c);
          const rows = existingId === null ? [] : await listMessages(db, user.id, existingId);
          interface Checked {
            /** Null for the new message, which is not stored yet. */
            id: string | null;
            text: string;
            recent: ScreenTurn[];
          }
          const toCheck: Checked[] = [
            ...rows.flatMap((row, index) =>
              isWaiting(row)
                ? [{ id: row.id, text: row.content, recent: turnsBefore(rows, index) }]
                : [],
            ),
            { id: null, text: content, recent: turnsBefore(rows, rows.length) },
          ];
          const check = await assessAll(
            toCheck,
            (item) => item.text,
            (item, hurry) => classifyRisk(client, item.recent, item.text, hurry),
          );

          // Neither a crisis message nor an unread message is written to the logs.
          // Cloudflare stores each log line with the request it came from, which would
          // tie it to a person.
          if (check.outcome === "crisis") {
            // The new message is answered by the crisis message only if it was assessed.
            // Otherwise it is stored as still waiting for the check.
            const newAssessed = check.checked.some((item) => item.id === null);
            let stored: Awaited<ReturnType<typeof storeUserMessage>>;
            try {
              stored = await storeUserMessage(db, {
                userId: user.id,
                conversationId: existingId,
                content,
                check: "crisis",
                unchecked: !newAssessed,
                checked: check.checked.flatMap((item) => (item.id === null ? [] : [item.id])),
              });
            } catch (err) {
              logRequestFailure(c, err);
              return eventStream(c, (send) => showCrisis(send, null));
            }
            return eventStream(c, async (send) => {
              await send("accepted", {
                conversationId: stored.conversationId,
                message: toChatMessage(stored.userMessage),
              });
              await showCrisis(send, stored.crisisMessage);
            });
          }

          await markCleared(
            db,
            user.id,
            check.cleared.flatMap((item) => (item.id === null ? [] : [item.id])),
          );
          if (check.outcome === "unscreened") {
            const stored = await storeUserMessage(db, {
              userId: user.id,
              conversationId: existingId,
              content,
              check: check.cleared.some((item) => item.id === null) ? "clear" : "waiting",
            });
            return eventStream(c, async (send) => {
              await send("accepted", {
                conversationId: stored.conversationId,
                message: toChatMessage(stored.userMessage),
              });
              await notScreened(send);
            });
          }

          if (
            existingId !== null &&
            (await countMessages(db, user.id, existingId)) >= MAX_CONVERSATION_MESSAGES
          ) {
            return errorResponse(
              c,
              409,
              "conversation_full",
              `This conversation has reached its limit. Start a new one to keep going. ${HELPLINES_IN_BRIEF}`,
            );
          }
          const reservedOn = await reserveReply(db, user.id);
          if (reservedOn === null) return dailyLimit(c);

          let stored: Awaited<ReturnType<typeof storeUserMessage>>;
          let cleared: Cleared;
          try {
            stored = await storeUserMessage(db, {
              userId: user.id,
              conversationId: existingId,
              content,
              check: "clear",
            });
            // Read the conversation again now that the message is in it. Another tab may
            // have added a message that is still waiting on the check; if so it is
            // checked here, before the coach is shown any of it.
            cleared = await clearWaiting(c, client, stored.conversationId);
          } catch (err) {
            await refundReply(db, user.id, reservedOn).catch(() => undefined);
            throw err;
          }
          const { conversationId: storedIn, userMessage } = stored;
          const accepted = (send: Send) =>
            send("accepted", { conversationId: storedIn, message: toChatMessage(userMessage) });

          const turn = cleared.outcome === "clear" ? coachTurn(cleared.rows) : null;
          if (turn?.kind !== "ask") {
            await refundReply(db, user.id, reservedOn).catch(() => undefined);
            return eventStream(c, async (send) => {
              await accepted(send);
              if (cleared.outcome === "crisis") await showCrisis(send, cleared.message);
              else if (turn?.kind !== "answered") await notScreened(send);
              else if (turn.by !== null) {
                // Another tab's message was answered in the moment between storing this
                // one and reading the conversation back. That answer, most likely the
                // crisis message, is the newest thing in the conversation: show it.
                await send("reply", { message: toChatMessage(turn.by) });
              } else {
                // Cleared, and then deleted in another tab: there is nothing to answer.
                await send("error", {
                  code: "conversation_deleted",
                  message: `That conversation was deleted before Kindred could reply. ${HELPLINES_IN_BRIEF}`,
                });
              }
            });
          }

          return eventStream(c, async (send) => {
            await accepted(send);
            await writeReply(c, send, {
              client,
              conversationId: storedIn,
              answering: turn.answering.id,
              history: turn.history,
              reservedOn,
            });
          });
        },
      )

      // Ask again for a reply to a message that never got one (the AI screen or the
      // coach was down, or the page was closed before it finished). Also a stream of events.
      .post(
        "/conversations/:id/reply",
        zValidator("param", conversationParam, (result, c) => {
          if (!result.success) return notFound(c);
        }),
        async (c) => {
          const user = c.var.user;
          const db = await c.var.db();
          const { id } = c.req.valid("param");
          if (!(await findConversation(db, user.id, id))) return notFound(c);

          // Every message the check has not finished with goes through it now: that is
          // one reason a message can be waiting for its reply.
          const client = modelClient(c);
          const cleared = await clearWaiting(c, client, id);
          if (cleared.outcome === "crisis") {
            return eventStream(c, (send) => showCrisis(send, cleared.message));
          }
          if (cleared.outcome === "unscreened") return eventStream(c, notScreened);

          const turn = coachTurn(cleared.rows);
          if (turn.kind === "waiting") return eventStream(c, notScreened);
          // Nothing at all: the conversation was deleted in another tab after it was found.
          if (turn.kind === "answered" && turn.by === null) return notFound(c);
          if (turn.kind === "answered") {
            return errorResponse(c, 409, "already_answered", "That message already has a reply.");
          }

          const reservedOn = await reserveReply(db, user.id);
          if (reservedOn === null) return dailyLimit(c);

          return eventStream(c, (send) =>
            writeReply(c, send, {
              client,
              conversationId: id,
              answering: turn.answering.id,
              history: turn.history,
              reservedOn,
            }),
          );
        },
      )
  );
}
