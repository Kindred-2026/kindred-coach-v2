import { sql } from "drizzle-orm";
import { boolean, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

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

export type User = typeof users.$inferSelect;
export type Session = typeof sessions.$inferSelect;
