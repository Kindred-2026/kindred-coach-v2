import { zValidator } from "@hono/zod-validator";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import {
  type ChatEvent,
  DAILY_REPLY_LIMIT,
  MAX_CONVERSATION_MESSAGES,
  MAX_MESSAGE_CHARS,
  type MessageRole,
} from "../../shared/chat.ts";
import { CANNOT_REPLY_MESSAGE } from "../../shared/crisis.ts";
import {
  classifyRisk,
  createModelClient,
  describeModelError,
  type ModelClient,
  type ModelMessage,
  ReplyDeclinedError,
  streamCoachReply,
} from "../chat/model.ts";
import { coachSystemPrompt } from "../chat/prompt.ts";
import { assessRisk } from "../chat/safety.ts";
import {
  type Answer,
  countMessages,
  deleteConversation,
  findConversation,
  listConversations,
  listMessages,
  modelWindow,
  recentTurns,
  refundReply,
  reserveReply,
  storeAnswer,
  storeUserMessage,
  toChatMessage,
} from "../chat/store.ts";
import { withDb } from "../db.ts";
import type { AppContext, AppEnv } from "../env.ts";
import { errorResponse } from "../errors.ts";
import { describeError, log } from "../log.ts";
import { requireOnboarded } from "../middleware/require-onboarded.ts";

export interface ChatOptions {
  requireUser: MiddlewareHandler<AppEnv>;
  /** The network. Tests replace it; production passes the real `fetch`. */
  fetch: typeof fetch;
}

const newMessage = z.object({
  content: z
    .string()
    // The database cannot store this character, and it carries no meaning.
    .transform((text) => text.replaceAll("\u0000", ""))
    .pipe(z.string().trim().min(1).max(MAX_MESSAGE_CHARS)),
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

export function chatRoutes(options: ChatOptions) {
  const modelClient = (c: AppContext) => createModelClient(c.env.ANTHROPIC_API_KEY, options.fetch);

  const dailyLimit = (c: AppContext) =>
    errorResponse(
      c,
      429,
      "daily_limit",
      `You've reached today's limit of ${DAILY_REPLY_LIMIT} replies. It resets at midnight UTC.`,
    );

  /** Tells the person what became of an answer once it has been through the database. */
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
   * Call it only for a conversation whose newest message the safety check has cleared.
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
        storeAnswer(db, {
          userId: user.id,
          conversationId: input.conversationId,
          answering: input.answering,
          answer: { role: "assistant", reply },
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
      if (err instanceof ReplyDeclinedError) {
        log.warn("chat.reply_declined", { requestId: c.var.requestId, userId: user.id });
        await send("error", {
          code: "declined",
          message: "Kindred couldn't answer that one. Try putting it another way.",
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
        message: "Kindred couldn't reply just now. Your message is saved. Try again in a moment.",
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
              `Write a message of up to ${MAX_MESSAGE_CHARS} characters.`,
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
          // could turn the message away. Nothing is shown to the coach until it passes.
          const client = modelClient(c);
          const recent = existingId === null ? [] : await recentTurns(db, user.id, existingId);
          const risk = await assessRisk(content, () => classifyRisk(client, recent, content));

          if (risk.outcome !== "clear") {
            const crisis = risk.outcome === "crisis";
            const stored = await storeUserMessage(db, {
              userId: user.id,
              conversationId: existingId,
              content,
              crisis,
            });
            // Neither outcome is written to the logs. Cloudflare stores each log line
            // with the request it came from, which would tie it to a person.
            return eventStream(c, async (send) => {
              await send("accepted", {
                conversationId: stored.conversationId,
                message: toChatMessage(stored.userMessage),
              });
              if (stored.crisisMessage) {
                await send("reply", { message: toChatMessage(stored.crisisMessage) });
              } else {
                await send("error", { code: "not_screened", message: CANNOT_REPLY_MESSAGE });
              }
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
              "This conversation has reached its limit. Start a new one to keep going.",
            );
          }
          const reservedOn = await reserveReply(db, user.id);
          if (reservedOn === null) return dailyLimit(c);

          let stored: Awaited<ReturnType<typeof storeUserMessage>>;
          let history: ModelMessage[];
          try {
            stored = await storeUserMessage(db, {
              userId: user.id,
              conversationId: existingId,
              content,
              crisis: false,
            });
            history = modelWindow(await listMessages(db, user.id, stored.conversationId));
          } catch (err) {
            await refundReply(db, user.id, reservedOn).catch(() => undefined);
            throw err;
          }
          const { conversationId: storedIn, userMessage } = stored;

          return eventStream(c, async (send) => {
            await send("accepted", {
              conversationId: storedIn,
              message: toChatMessage(userMessage),
            });
            await writeReply(c, send, {
              client,
              conversationId: storedIn,
              answering: userMessage.id,
              history,
              reservedOn,
            });
          });
        },
      )

      // Ask again for a reply to a message that never got one (the model was down,
      // or the page was closed before it finished). Also a stream of events.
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

          const rows = await listMessages(db, user.id, id);
          const waiting = rows.at(-1);
          if (waiting?.role !== "user") {
            return errorResponse(c, 409, "already_answered", "That message already has a reply.");
          }

          // The message may never have been read by the AI screen (that is one reason
          // it can be waiting), so it goes through the whole safety check again.
          const client = modelClient(c);
          const recent = rows
            .slice(0, -1)
            .slice(-6)
            .map((row) => ({ role: row.role as MessageRole, content: row.content }));
          const risk = await assessRisk(waiting.content, () =>
            classifyRisk(client, recent, waiting.content),
          );
          if (risk.outcome === "crisis") {
            const answer = await storeAnswer(db, {
              userId: user.id,
              conversationId: id,
              answering: waiting.id,
              answer: { role: "crisis_support" },
            });
            return eventStream(c, (send) => report(send, answer));
          }
          if (risk.outcome === "unscreened") {
            return eventStream(c, (send) =>
              send("error", { code: "not_screened", message: CANNOT_REPLY_MESSAGE }),
            );
          }

          const reservedOn = await reserveReply(db, user.id);
          if (reservedOn === null) return dailyLimit(c);

          const history = modelWindow(rows);
          return eventStream(c, (send) =>
            writeReply(c, send, {
              client,
              conversationId: id,
              answering: waiting.id,
              history,
              reservedOn,
            }),
          );
        },
      )
  );
}
