import {
  chatUsage,
  consents,
  conversations,
  type Db,
  eveningReflections,
  gratitudeEntries,
  habitChecks,
  habits,
  messages,
  morningCheckIns,
  phoneCodesSent,
  phones,
  reminderDeliveries,
  reminderSettings,
  reminders,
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
 * The test allows one exception by name, `phone_codes_sent`, described below.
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
  // The check-ins, each under the day it was written for. "updatedAt" is when it was
  // last changed.
  morning_check_ins: (db, userId) =>
    db
      .select({
        day: morningCheckIns.day,
        mentalLoad: morningCheckIns.mentalLoad,
        goals: morningCheckIns.goals,
        note: morningCheckIns.note,
        createdAt: morningCheckIns.createdAt,
        updatedAt: morningCheckIns.updatedAt,
      })
      .from(morningCheckIns)
      .where(eq(morningCheckIns.userId, userId))
      .orderBy(asc(morningCheckIns.day)),
  evening_reflections: (db, userId) =>
    db
      .select({
        day: eveningReflections.day,
        mood: eveningReflections.mood,
        wentWell: eveningReflections.wentWell,
        wasHard: eveningReflections.wasHard,
        intention: eveningReflections.intention,
        createdAt: eveningReflections.createdAt,
        updatedAt: eveningReflections.updatedAt,
      })
      .from(eveningReflections)
      .where(eq(eveningReflections.userId, userId))
      .orderBy(asc(eveningReflections.day)),
  gratitude_entries: (db, userId) =>
    db
      .select({
        day: gratitudeEntries.day,
        content: gratitudeEntries.content,
        createdAt: gratitudeEntries.createdAt,
        updatedAt: gratitudeEntries.updatedAt,
      })
      .from(gratitudeEntries)
      .where(eq(gratitudeEntries.userId, userId))
      .orderBy(asc(gratitudeEntries.day)),
  // "archivedOn" is the day a habit was set aside, if it has been.
  habits: (db, userId) =>
    db
      .select({
        id: habits.id,
        name: habits.name,
        description: habits.description,
        startedOn: habits.startedOn,
        archivedOn: habits.archivedOn,
        createdAt: habits.createdAt,
        updatedAt: habits.updatedAt,
      })
      .from(habits)
      .where(eq(habits.userId, userId))
      .orderBy(asc(habits.id)),
  // Each day a habit was done.
  habit_checks: (db, userId) =>
    db
      .select({
        habitId: habitChecks.habitId,
        day: habitChecks.day,
        createdAt: habitChecks.createdAt,
      })
      .from(habitChecks)
      .where(eq(habitChecks.userId, userId))
      .orderBy(asc(habitChecks.day), asc(habitChecks.habitId)),
  // The value inside the unsubscribe link is left out: whoever holds it can switch
  // the person's email reminders off.
  reminder_settings: (db, userId) =>
    db
      .select({
        timeZone: reminderSettings.timeZone,
        emailOn: reminderSettings.emailOn,
        emailAgreedAt: reminderSettings.emailAgreedAt,
        emailAgreedTo: reminderSettings.emailAgreedTo,
        emailStopped: reminderSettings.emailStopped,
        smsOn: reminderSettings.smsOn,
        smsAgreedAt: reminderSettings.smsAgreedAt,
        smsAgreedTo: reminderSettings.smsAgreedTo,
        smsStopped: reminderSettings.smsStopped,
        createdAt: reminderSettings.createdAt,
        updatedAt: reminderSettings.updatedAt,
      })
      .from(reminderSettings)
      .where(eq(reminderSettings.userId, userId)),
  // The number given for text messages and when it was confirmed. Of a code waiting
  // to be entered: when it stops working and how many wrong tries it has had. The
  // stored form of the code itself is left out: it is a key to confirming the number.
  phones: (db, userId) =>
    db
      .select({
        number: phones.number,
        confirmedAt: phones.confirmedAt,
        codeExpiresAt: phones.codeExpiresAt,
        codeTries: phones.codeTries,
      })
      .from(phones)
      .where(eq(phones.userId, userId)),
  // When a code was texted at this person's request, kept for a day to limit how many
  // can be sent. Which number each went to is stored only as a keyed hash, a value of
  // ours that means nothing to anyone else, so it is left out. This is the one table
  // whose rows are not deleted with the account: they lose the account instead, and
  // go when their day is up (see `phoneCodesSent` in the schema). A row that has lost
  // its account is nobody's, and is in nobody's export.
  phone_codes_sent: (db, userId) =>
    db
      .select({ sentAt: phoneCodesSent.sentAt })
      .from(phoneCodesSent)
      .where(eq(phoneCodesSent.userId, userId))
      .orderBy(asc(phoneCodesSent.sentAt)),
  reminders: (db, userId) =>
    db
      .select({
        kind: reminders.kind,
        at: reminders.at,
        on: reminders.on,
        nextAt: reminders.nextAt,
        updatedAt: reminders.updatedAt,
      })
      .from(reminders)
      .where(eq(reminders.userId, userId))
      .orderBy(asc(reminders.kind)),
  // What was sent, or not, and why: kept for a limited time (see the privacy page).
  reminder_deliveries: (db, userId) =>
    db
      .select({
        kind: reminderDeliveries.kind,
        day: reminderDeliveries.day,
        channel: reminderDeliveries.channel,
        dueAt: reminderDeliveries.dueAt,
        status: reminderDeliveries.status,
        reason: reminderDeliveries.reason,
        updatedAt: reminderDeliveries.updatedAt,
      })
      .from(reminderDeliveries)
      .where(eq(reminderDeliveries.userId, userId))
      .orderBy(asc(reminderDeliveries.dueAt), asc(reminderDeliveries.kind)),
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
