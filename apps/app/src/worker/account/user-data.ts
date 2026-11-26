import {
  chatUsage,
  consents,
  conversations,
  type Db,
  messages,
  sessions,
  type User,
} from "@kindred/db";
import { asc, eq } from "drizzle-orm";

type Reader = (db: Db, userId: string) => PromiseLike<unknown[]>;

/**
 * Every table that holds a person's data, and what their export shows from it.
 *
 * A test compares this list with the database itself: a new table that points at
 * `users` fails the build until it is added here, and until deleting the user also
 * deletes its rows. So nothing can be left out of an export or survive a deletion.
 */
export const USER_DATA_TABLES = {
  consents: (db, userId) =>
    db
      .select({
        kind: consents.kind,
        version: consents.version,
        region: consents.region,
        grantedAt: consents.grantedAt,
        withdrawnAt: consents.withdrawnAt,
      })
      .from(consents)
      .where(eq(consents.userId, userId))
      .orderBy(asc(consents.grantedAt)),
  // When each device signed in and was last active. The session ids themselves are
  // sign-in credentials, so they are left out.
  sessions: (db, userId) =>
    db
      .select({
        createdAt: sessions.createdAt,
        lastSeenAt: sessions.lastSeenAt,
        expiresAt: sessions.expiresAt,
      })
      .from(sessions)
      .where(eq(sessions.userId, userId))
      .orderBy(asc(sessions.createdAt)),
  conversations: (db, userId) =>
    db
      .select({
        id: conversations.id,
        createdAt: conversations.createdAt,
        updatedAt: conversations.updatedAt,
      })
      .from(conversations)
      .where(eq(conversations.userId, userId))
      .orderBy(asc(conversations.id)),
  // Everything said in both directions. "crisis_support" marks the app's own fixed
  // message; "assistant" marks a reply written by the AI model named beside it, with
  // why it stopped and its size in tokens (the model provider's unit of text).
  messages: (db, userId) =>
    db
      .select({
        conversationId: messages.conversationId,
        role: messages.role,
        content: messages.content,
        model: messages.model,
        stopReason: messages.stopReason,
        inputTokens: messages.inputTokens,
        outputTokens: messages.outputTokens,
        screenedAt: messages.screenedAt,
        createdAt: messages.createdAt,
      })
      .from(messages)
      .where(eq(messages.userId, userId))
      .orderBy(asc(messages.id)),
  // How many coach replies were asked for on each day.
  chat_usage: (db, userId) =>
    db
      .select({ day: chatUsage.day, replies: chatUsage.replies })
      .from(chatUsage)
      .where(eq(chatUsage.userId, userId))
      .orderBy(asc(chatUsage.day)),
} satisfies Record<string, Reader>;

/** Everything held about one person, in a form they can read and keep. */
export async function buildExport(db: Db, user: User) {
  const records: Record<string, unknown[]> = {};
  for (const [table, read] of Object.entries(USER_DATA_TABLES)) {
    records[table] = await read(db, user.id);
  }
  return {
    exportedAt: new Date().toISOString(),
    account: {
      id: user.id,
      signInId: user.auth0Sub,
      email: user.email,
      emailVerified: user.emailVerified,
      displayName: user.displayName,
      timezone: user.timezone,
      region: user.region,
      adultConfirmedAt: user.adultConfirmedAt,
      consentVersion: user.consentVersion,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    },
    ...records,
  };
}
