import { sql } from "drizzle-orm";
import {
  boolean,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

const timestamptz = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

/**
 * One row per person. Auth0 owns credentials; this table owns everything else.
 * `id` is the only user identifier the rest of the schema may reference.
 */
export const users = pgTable("users", {
  id: uuid().primaryKey().default(sql`uuidv7()`),
  auth0Sub: text("auth0_sub").notNull().unique(),
  // Not unique: one person can hold two Auth0 identities with the same address.
  email: text(),
  emailVerified: boolean("email_verified").notNull().default(false),
  displayName: text("display_name"),
  // IANA zone name such as "America/Edmonton". Null until the app has asked the browser.
  timezone: text(),
  // Province or territory code the person said they live in. Null until they have said.
  region: text(),
  // When they confirmed they are 18 or older.
  adultConfirmedAt: timestamptz("adult_confirmed_at"),
  // The version of the terms and privacy text they currently agree to. Null if they
  // have never agreed or have withdrawn. The full history is in `consents`.
  consentVersion: text("consent_version"),
  createdAt: timestamptz("created_at").notNull().defaultNow(),
  updatedAt: timestamptz("updated_at").notNull().defaultNow(),
});

/**
 * Server-side sessions. The browser holds only an encrypted cookie carrying `id`.
 * Deleting a row signs that browser out on its next request.
 */
export const sessions = pgTable(
  "sessions",
  {
    id: text().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // Auth0's session id, used to honour back-channel logout.
    auth0Sid: text("auth0_sid"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    lastSeenAt: timestamptz("last_seen_at").notNull().defaultNow(),
    expiresAt: timestamptz("expires_at").notNull(),
  },
  (t) => [
    index("sessions_user_id_idx").on(t.userId),
    index("sessions_auth0_sid_idx").on(t.auth0Sid),
    index("sessions_expires_at_idx").on(t.expiresAt),
  ],
);

/**
 * The record of what each person agreed to, when, and where they said they lived.
 * Rows are only ever added, or marked withdrawn; they are never edited.
 */
export const consents = pgTable(
  "consents",
  {
    id: uuid().primaryKey().default(sql`uuidv7()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // What was agreed to, for example "terms" or "health_information".
    kind: text().notNull(),
    // Which text was agreed to.
    version: text().notNull(),
    region: text().notNull(),
    grantedAt: timestamptz("granted_at").notNull().defaultNow(),
    withdrawnAt: timestamptz("withdrawn_at"),
  },
  (t) => [index("consents_user_id_idx").on(t.userId)],
);

/**
 * One row per account deletion. The person's own rows are removed at once; this row
 * tracks the follow-up work at other companies (today: removing the Auth0 login) so
 * it is retried until it succeeds instead of being silently skipped.
 *
 * It deliberately has no link to `users`: that row no longer exists. `auth0_sub` is
 * kept only while it is still needed to finish the job, then cleared.
 */
export const accountDeletions = pgTable(
  "account_deletions",
  {
    id: uuid().primaryKey().default(sql`uuidv7()`),
    userId: uuid("user_id").notNull(),
    auth0Sub: text("auth0_sub"),
    requestedAt: timestamptz("requested_at").notNull().defaultNow(),
    completedAt: timestamptz("completed_at"),
    attempts: integer().notNull().default(0),
    // A short code for the most recent failure, never a message.
    lastError: text("last_error"),
  },
  (t) => [index("account_deletions_auth0_sub_idx").on(t.auth0Sub)],
);

/**
 * One thread of talk with the coach. It has no title or summary of its own: what was
 * said lives only in `messages`.
 */
export const conversations = pgTable(
  "conversations",
  {
    id: uuid().primaryKey().default(sql`uuidv7()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    // When the most recent message was added.
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (t) => [index("conversations_user_id_updated_at_idx").on(t.userId, t.updatedAt)],
);

/**
 * What the person wrote and what they were shown in reply, in order. Ids are
 * time-ordered, so sorting by `id` is sorting by when each was written.
 *
 * `user_id` repeats the conversation's owner so that every read and write can be
 * scoped to the signed-in person directly.
 */
export const messages = pgTable(
  "messages",
  {
    id: uuid().primaryKey().default(sql`uuidv7()`),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // "user", "assistant" (written by the AI model) or "crisis_support" (the app's
    // fixed crisis message, never written by the model).
    role: text().notNull(),
    content: text().notNull(),
    // For "assistant" rows: the model that wrote it, why it stopped, and what it cost.
    model: text(),
    stopReason: text("stop_reason"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    // For "user" rows: when the safety check finished with the message. Either it was
    // cleared for the coach, or the crisis message was shown in reply. While this is
    // empty the check has not finished, and the coach must not be asked to reply to
    // the conversation.
    screenedAt: timestamptz("screened_at"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("messages_conversation_id_id_idx").on(t.conversationId, t.id),
    index("messages_user_id_idx").on(t.userId),
  ],
);

/**
 * How many coach replies each person has asked for on each day (UTC). Kept apart
 * from `messages` so that deleting a conversation does not reset the day's allowance.
 */
export const chatUsage = pgTable(
  "chat_usage",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    day: date({ mode: "string" }).notNull(),
    replies: integer().notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.userId, t.day] })],
);

export type User = typeof users.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type Conversation = typeof conversations.$inferSelect;
export type Message = typeof messages.$inferSelect;
