import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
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
    // When the person last proved who they are to Auth0, if Auth0 said (`auth_time`).
    // It always says for a sign-in that asked for that proof afresh. An ordinary sign-in
    // can be waved through on the strength of an earlier one, so this can be well before
    // `created_at`. Changing how you sign in needs it to be recent.
    authenticatedAt: timestamptz("authenticated_at"),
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

/*
 * Check-ins. Each belongs to a calendar day as the person lived it: the date on their
 * own device when they wrote it. One per person per day is the primary key, so a second
 * save for the same day changes the first and can never sit beside it.
 *
 * Answers that are a choice from a fixed list carry a CHECK, and so does the length of
 * each longer piece of writing, so nothing else can be stored in those whatever the
 * server code allows. (A CHECK passes when the column is empty.) The small things to do
 * in a morning check-in are limited to three here; the server limits how long each is.
 */

/** The morning check-in. Every answer is optional; an entry with none is not stored. */
export const morningCheckIns = pgTable(
  "morning_check_ins",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    day: date({ mode: "string" }).notNull(),
    // How clear their mind is: "clear", "scattered", "heavy" or "overwhelmed".
    mentalLoad: text("mental_load"),
    // Up to three small things to do today, in the order they were written.
    goals: text().array().notNull().default(sql`'{}'`),
    note: text(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.day] }),
    check(
      "morning_check_ins_mental_load_check",
      sql`${t.mentalLoad} in ('clear', 'scattered', 'heavy', 'overwhelmed')`,
    ),
    check("morning_check_ins_goals_check", sql`cardinality(${t.goals}) <= 3`),
    check("morning_check_ins_note_check", sql`char_length(${t.note}) <= 2000`),
  ],
);

/** The evening reflection. Every answer is optional; an entry with none is not stored. */
export const eveningReflections = pgTable(
  "evening_reflections",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    day: date({ mode: "string" }).notNull(),
    // How the day was: "great", "good", "okay", "difficult" or "rough".
    mood: text(),
    wentWell: text("went_well"),
    wasHard: text("was_hard"),
    // What they want to carry into tomorrow. Shown back on the next morning's check-in.
    intention: text(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.day] }),
    check(
      "evening_reflections_mood_check",
      sql`${t.mood} in ('great', 'good', 'okay', 'difficult', 'rough')`,
    ),
    check(
      "evening_reflections_length_check",
      sql`char_length(${t.wentWell}) <= 2000 and char_length(${t.wasHard}) <= 2000 and char_length(${t.intention}) <= 2000`,
    ),
  ],
);

/** What the person was grateful for on a day, in their own words. */
export const gratitudeEntries = pgTable(
  "gratitude_entries",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    day: date({ mode: "string" }).notNull(),
    content: text().notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.day] }),
    check("gratitude_entries_content_check", sql`char_length(${t.content}) between 1 and 2000`),
  ],
);

/**
 * Something the person wants to do every day. Setting a habit aside keeps its history;
 * deleting it removes the history too.
 */
export const habits = pgTable(
  "habits",
  {
    id: uuid().primaryKey().default(sql`uuidv7()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text().notNull(),
    description: text(),
    // The first day it counts for, and the day it was set aside (it does not count
    // for that day or any after). Both are the date on the person's device. A habit
    // brought back after being set aside starts again from the day it came back.
    startedOn: date("started_on", { mode: "string" }).notNull(),
    archivedOn: date("archived_on", { mode: "string" }),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("habits_user_id_idx").on(t.userId),
    // Not a rule of its own (`id` is already unique): it is what lets a tick point at
    // a habit and its owner together. See `habit_checks`.
    unique("habits_id_user_id_key").on(t.id, t.userId),
    check("habits_name_check", sql`char_length(${t.name}) between 1 and 100`),
    check("habits_description_check", sql`char_length(${t.description}) <= 500`),
    check("habits_archived_on_check", sql`${t.archivedOn} >= ${t.startedOn}`),
  ],
);

/**
 * A day on which a habit was done. There is a row or there is not: undoing a tick
 * deletes it. The key makes a second tick for the same day impossible.
 *
 * `user_id` repeats the habit's owner so that every read can be scoped to the
 * signed-in person directly. The link to the habit is by habit and owner together, so
 * the database itself refuses a tick filed under anyone but the habit's owner.
 */
export const habitChecks = pgTable(
  "habit_checks",
  {
    habitId: uuid("habit_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    day: date({ mode: "string" }).notNull(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.habitId, t.day] }),
    foreignKey({
      name: "habit_checks_habit_id_user_id_habits_fk",
      columns: [t.habitId, t.userId],
      foreignColumns: [habits.id, habits.userId],
    }).onDelete("cascade"),
    index("habit_checks_user_id_day_idx").on(t.userId, t.day),
  ],
);

/**
 * How a person has asked to be reminded: one row each, created the first time they
 * save reminder settings. The times themselves are in `reminders`.
 */
export const reminderSettings = pgTable(
  "reminder_settings",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    // The IANA zone the reminder times are in: the zone of the person's device the
    // first time they saved, changed afterwards only when they choose to move their
    // reminders to the zone their device is now in. Reminders are the one thing the
    // server times by a stored zone, because no device is present when they are sent.
    timeZone: text("time_zone").notNull(),
    emailOn: boolean("email_on").notNull().default(false),
    // When they last switched email reminders on, and which wording they agreed to.
    // This is the record of consent that anti-spam law asks the sender to keep.
    emailAgreedAt: timestamptz("email_agreed_at"),
    emailAgreedTo: text("email_agreed_to"),
    // Set when email reminders were switched off other than on the settings page:
    // by the link in an email, or by us because the address could not be delivered to.
    emailStopped: text("email_stopped"),
    // The unguessable value in each email's unsubscribe link: 64 hexadecimal
    // characters. Not a password: it can only switch email reminders off.
    stopToken: text("stop_token").notNull().unique(),
    // Text messages, kept the same way as email: whether they are on, when the person
    // last switched them on and which wording they agreed to, and why they were
    // switched off if not on the settings page: the phone replied STOP (`reply`), or
    // the number could not be delivered to (`undeliverable`).
    smsOn: boolean("sms_on").notNull().default(false),
    smsAgreedAt: timestamptz("sms_agreed_at"),
    smsAgreedTo: text("sms_agreed_to"),
    smsStopped: text("sms_stopped"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    check("reminder_settings_time_zone_check", sql`char_length(${t.timeZone}) between 1 and 64`),
    check(
      "reminder_settings_email_stopped_check",
      sql`${t.emailStopped} in ('link', 'undeliverable')`,
    ),
    // Email can only be on with a record of when it was agreed to.
    check(
      "reminder_settings_email_agreed_check",
      sql`not ${t.emailOn} or (${t.emailAgreedAt} is not null and ${t.emailAgreedTo} is not null)`,
    ),
    check("reminder_settings_stop_token_check", sql`char_length(${t.stopToken}) >= 32`),
    check(
      "reminder_settings_sms_stopped_check",
      sql`${t.smsStopped} in ('reply', 'undeliverable')`,
    ),
    // Text messages can only be on with a record of when they were agreed to.
    check(
      "reminder_settings_sms_agreed_check",
      sql`not ${t.smsOn} or (${t.smsAgreedAt} is not null and ${t.smsAgreedTo} is not null)`,
    ),
  ],
);

/**
 * The mobile number a person gave for text-message reminders: one row each, deleted
 * when they remove the number. A number is used only once the person has typed in the
 * code texted to it (`confirmed_at`). Not unique on the number: two accounts may share
 * a phone.
 *
 * The code itself is never stored, only a keyed hash of it, with when it stops working
 * and how many wrong tries it has had.
 */
export const phones = pgTable(
  "phones",
  {
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    // "+1" and ten digits.
    number: text().notNull(),
    confirmedAt: timestamptz("confirmed_at"),
    codeHash: text("code_hash"),
    codeExpiresAt: timestamptz("code_expires_at"),
    codeTries: integer("code_tries").notNull().default(0),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    check("phones_number_check", sql`${t.number} ~ '^\\+1[2-9][0-9]{9}$'`),
    // A code always has a time it stops working.
    check("phones_code_check", sql`(${t.codeHash} is null) = (${t.codeExpiresAt} is null)`),
    index("phones_number_idx").on(t.number),
  ],
);

/**
 * One row for every code texted to confirm a phone number: who asked, and when. It is
 * what limits how many codes one person can ask for, and how many any one phone can be
 * sent whoever asks. Rows are deleted after a day by the hourly housekeeping.
 *
 * Kept apart from `phones` so that removing a number, or giving another, does not
 * start the limits afresh: that could be used to text somebody else's phone without
 * end. So that a removed number is not kept here either, `number_key` is a keyed hash
 * of the number the code went to, never the number.
 *
 * For the same reason a row outlasts the account that asked. This is the one table
 * whose rows are not deleted with the user: `user_id` is emptied instead, and what is
 * left for the rest of its day is a time and that keyed hash, tied to nobody. Were the
 * rows deleted, someone could have three codes sent to a phone, delete the account,
 * make another and begin again.
 */
export const phoneCodesSent = pgTable(
  "phone_codes_sent",
  {
    id: uuid().primaryKey().default(sql`uuidv7()`),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    numberKey: text("number_key").notNull(),
    sentAt: timestamptz("sent_at").notNull().defaultNow(),
  },
  (t) => [
    index("phone_codes_sent_user_id_sent_at_idx").on(t.userId, t.sentAt),
    index("phone_codes_sent_number_key_sent_at_idx").on(t.numberKey, t.sentAt),
  ],
);

/**
 * One row per kind of reminder a person has set a time for. `nextAt` is the exact
 * moment the next one is due, worked out from `at` in the person's zone; it is null
 * while the reminder is off. The scheduled job reads only this column to find its work.
 */
export const reminders = pgTable(
  "reminders",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text().notNull(),
    // Clock time, "HH:MM", in the zone held in `reminder_settings`.
    at: text().notNull(),
    on: boolean().notNull().default(false),
    nextAt: timestamptz("next_at"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.kind] }),
    check("reminders_kind_check", sql`${t.kind} in ('morning', 'evening')`),
    check("reminders_at_check", sql`${t.at} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`),
    check("reminders_next_at_check", sql`${t.on} = (${t.nextAt} is not null)`),
    index("reminders_next_at_idx").on(t.nextAt).where(sql`${t.nextAt} is not null`),
  ],
);

/**
 * Every reminder the app decided to send, and what became of it. A row is written
 * before anything is sent, so the same reminder is never sent twice, and each row is
 * kept for a while so a person can see what they were sent. The one exception: a row
 * still waiting is removed when the person changes that reminder's time or switches it
 * off, so nothing goes out for the old time. A text that has been tried is not
 * removed even then, because it may already have gone: it is marked `skipped` with
 * the reason `changed`, and so goes on holding its day.
 *
 * `status`: `queued` (waiting to be sent), `sending` (handed to the sender; if the app
 * stopped at that moment it is written off as failed 15 minutes later and never sent
 * again), `sent`, `skipped` (not needed, for example the check-in was already done),
 * `failed` and `missed` (not sent in time). `reason` is a short code, never text from
 * a person or a provider.
 */
export const reminderDeliveries = pgTable(
  "reminder_deliveries",
  {
    id: uuid().primaryKey().default(sql`uuidv7()`),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text().notNull(),
    // The calendar day, in the person's zone, that the reminder was for.
    day: date({ mode: "string" }).notNull(),
    channel: text().notNull(),
    dueAt: timestamptz("due_at").notNull(),
    status: text().notNull().default("queued"),
    reason: text(),
    attempts: integer().notNull().default(0),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (t) => [
    // At most one of each kind, on each day, by each route: the guard against repeats.
    unique("reminder_deliveries_once_key").on(t.userId, t.kind, t.day, t.channel),
    check("reminder_deliveries_kind_check", sql`${t.kind} in ('morning', 'evening')`),
    check("reminder_deliveries_channel_check", sql`${t.channel} in ('email', 'sms')`),
    check(
      "reminder_deliveries_status_check",
      sql`${t.status} in ('queued', 'sending', 'sent', 'skipped', 'failed', 'missed')`,
    ),
    check("reminder_deliveries_reason_check", sql`${t.reason} ~ '^[a-z_]{1,40}$'`),
    index("reminder_deliveries_unfinished_idx")
      .on(t.dueAt)
      .where(sql`${t.status} in ('queued', 'sending')`),
    index("reminder_deliveries_created_at_idx").on(t.createdAt),
  ],
);

export type User = typeof users.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type Conversation = typeof conversations.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type MorningCheckIn = typeof morningCheckIns.$inferSelect;
export type EveningReflection = typeof eveningReflections.$inferSelect;
export type GratitudeEntry = typeof gratitudeEntries.$inferSelect;
export type Habit = typeof habits.$inferSelect;
export type ReminderSettings = typeof reminderSettings.$inferSelect;
export type Phone = typeof phones.$inferSelect;
export type Reminder = typeof reminders.$inferSelect;
export type ReminderDelivery = typeof reminderDeliveries.$inferSelect;
