import {
  type Db,
  eveningReflections,
  morningCheckIns,
  reminderDeliveries,
  reminderSettings,
  reminders,
  users,
} from "@kindred/db";
import { and, asc, eq, inArray, lt, lte, sql } from "drizzle-orm";
import { PRIVACY_CONTACT_EMAIL } from "../../shared/legal.ts";
import {
  DELIVERY_RECORD_DAYS,
  MAX_REMINDER_ATTEMPTS,
  REMINDER_GRACE_MINUTES,
  type ReminderKind,
  reminderEmail,
} from "../../shared/reminders.ts";
import { dayAskedFor, nextOccurrence } from "../../shared/zone-time.ts";
import type { Bindings } from "../env.ts";
import { describeError, log } from "../log.ts";
import type { EmailSender, SendResult } from "./email.ts";
import { emailSetUp } from "./store.ts";

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

/** How many due reminders are taken in one step, and how many steps one run may take. */
const PLAN_BATCH = 100;
const PLAN_BATCHES = 20;
/** The most messages one run sends. The next run, minutes later, carries on. */
const SENDS_PER_RUN = 500;
/** A run stops taking new work after this long, so it has ended before the next begins. */
const RUN_BUDGET = 4 * MINUTE;
/** How long one message may take. A sender that never answers must not hold up the rest. */
const SEND_TIMEOUT = 20 * 1000;
/** A delivery still marked as being sent after this long was cut off part-way. */
const INTERRUPTED_AFTER = 15 * MINUTE;

export interface ReminderRun {
  /** The moment the run is for. Tests set it; production leaves it as the present. */
  now?: Date;
  /** Sends the email. Null when email has not been set up. */
  email: EmailSender | null;
  /** How long one message may take, in milliseconds. Tests shorten it. */
  sendTimeout?: number;
}

/**
 * One run of the reminder job, every few minutes.
 *
 * It works in three steps, each safe to repeat and safe to run twice at once, because
 * the platform may run a job late, twice, or not at all:
 *
 *  1. Plan. Each reminder whose time has come gets a delivery row if the person has
 *     email on, and its next time is moved to the next one still to come, in one
 *     transaction. The row's unique key is what
 *     makes a second reminder for the same day impossible.
 *  2. Give up on what is too late: a reminder for 08:00 is no use at noon.
 *  3. Deliver. Each row is marked as being sent before it is handed over. If the app
 *     stops at that moment the person may miss one reminder, but can never get two.
 */
export async function sendDueReminders(
  db: Db,
  env: Bindings,
  run: ReminderRun,
): Promise<Record<string, number>> {
  const started = Date.now();
  const now = run.now ?? new Date();
  const counts = { planned: 0, sent: 0, skipped: 0, failed: 0, missed: 0, put_back: 0 };

  // If planning fails, what is already waiting is still delivered, and the run is
  // reported as failed at the end.
  let planning: unknown = null;
  try {
    counts.planned = await plan(db, now);
  } catch (err) {
    planning = err;
    log.error("reminders.plan_failed", describeError(err));
  }

  const tooLate = await db
    .update(reminderDeliveries)
    .set({ status: "missed", reason: "late", updatedAt: now })
    .where(
      and(
        eq(reminderDeliveries.status, "queued"),
        lt(reminderDeliveries.dueAt, new Date(now.getTime() - REMINDER_GRACE_MINUTES * MINUTE)),
      ),
    )
    .returning({ id: reminderDeliveries.id });
  counts.missed = tooLate.length;

  const cutOff = await db
    .update(reminderDeliveries)
    .set({ status: "failed", reason: "interrupted", updatedAt: now })
    .where(
      and(
        eq(reminderDeliveries.status, "sending"),
        lt(reminderDeliveries.updatedAt, new Date(now.getTime() - INTERRUPTED_AFTER)),
      ),
    )
    .returning({ id: reminderDeliveries.id });
  counts.failed = cutOff.length;

  const waiting = await db
    .select({ id: reminderDeliveries.id })
    .from(reminderDeliveries)
    .where(and(eq(reminderDeliveries.status, "queued"), lte(reminderDeliveries.dueAt, now)))
    .orderBy(asc(reminderDeliveries.dueAt))
    .limit(SENDS_PER_RUN);

  // One at a time: the run has a single database connection, which takes one query at
  // a time. At a few hundred people that is seconds of work.
  for (const { id } of waiting) {
    if (Date.now() - started > RUN_BUDGET) break;
    const { outcome, halt } = await deliver(db, env, run, id, now);
    if (outcome) counts[outcome] += 1;
    // The sender is refusing everything. What is left waits for the next run, and
    // is given up on if that goes on past the time a reminder is still useful.
    if (halt) break;
  }

  if (planning !== null) {
    log.info("reminders.after_failed_plan", counts);
    throw new Error("Planning reminders failed");
  }
  return counts;
}

/** Step 1: turn each reminder that has come due into delivery rows, and set its next time. */
async function plan(db: Db, now: Date): Promise<number> {
  let planned = 0;
  for (let batch = 0; batch < PLAN_BATCHES; batch++) {
    const taken = await db.transaction(async (tx) => {
      const due = await tx
        .select({
          userId: reminders.userId,
          kind: reminders.kind,
          at: reminders.at,
          dueAt: reminders.nextAt,
          timeZone: reminderSettings.timeZone,
          emailOn: reminderSettings.emailOn,
        })
        .from(reminders)
        .innerJoin(reminderSettings, eq(reminderSettings.userId, reminders.userId))
        .where(lte(reminders.nextAt, now))
        .orderBy(asc(reminders.nextAt))
        .limit(PLAN_BATCH)
        // A run that overlaps this one passes over the rows held here.
        .for("update", { of: reminders, skipLocked: true });

      for (const row of due) {
        if (row.dueAt === null) continue;
        const mine = and(eq(reminders.userId, row.userId), eq(reminders.kind, row.kind));
        let day: string;
        let nextAt: Date;
        try {
          day = dayAskedFor(row.dueAt, row.at, row.timeZone);
          // From now, not from the time it was due: after a long stoppage this moves
          // straight to the next one still to come, rather than replaying each day.
          nextAt = nextOccurrence(row.at, row.timeZone, now).at;
        } catch {
          // A zone this runtime no longer knows. Look again tomorrow; nothing is sent.
          log.warn("reminders.zone_unknown", { userId: row.userId });
          await tx
            .update(reminders)
            .set({ nextAt: new Date(now.getTime() + DAY) })
            .where(mine);
          continue;
        }
        if (row.emailOn) {
          const added = await tx
            .insert(reminderDeliveries)
            .values({
              userId: row.userId,
              kind: row.kind,
              day,
              channel: "email",
              dueAt: row.dueAt,
              createdAt: now,
              updatedAt: now,
            })
            .onConflictDoNothing()
            .returning({ id: reminderDeliveries.id });
          planned += added.length;
        }
        await tx.update(reminders).set({ nextAt }).where(mine);
      }
      return due.length;
    });
    if (taken < PLAN_BATCH) break;
  }
  return planned;
}

type Outcome = "sent" | "skipped" | "failed" | "put_back";

/** Step 3, for one delivery. No outcome when another run took it first. */
export async function deliver(
  db: Db,
  env: Bindings,
  run: ReminderRun,
  id: string,
  now: Date,
): Promise<{ outcome: Outcome | null; halt?: boolean | undefined }> {
  const { email } = run;
  const mine = eq(reminderDeliveries.id, id);
  // Marked as being sent before anything is sent. Only one run can win this update.
  const [delivery] = await db
    .update(reminderDeliveries)
    .set({ status: "sending", attempts: sql`${reminderDeliveries.attempts} + 1`, updatedAt: now })
    .where(and(mine, eq(reminderDeliveries.status, "queued")))
    .returning();
  if (!delivery) return { outcome: null };

  const finish = async (
    status: "sent" | "skipped" | "failed" | "queued",
    reason?: string,
    halt?: boolean,
  ) => {
    await db
      .update(reminderDeliveries)
      .set({ status, reason: reason ?? null, updatedAt: now })
      .where(mine);
    if (status === "failed") log.warn("reminders.failed", { deliveryId: id, reason });
    const outcome: Outcome = status === "queued" ? "put_back" : status;
    return { outcome, halt };
  };

  // Read at the last moment: the person may have switched reminders off, lost their
  // confirmed address, or done the check-in since this was planned.
  const [person] = await db
    .select({
      email: users.email,
      emailVerified: users.emailVerified,
      consentVersion: users.consentVersion,
      emailOn: reminderSettings.emailOn,
      stopToken: reminderSettings.stopToken,
    })
    .from(users)
    .innerJoin(reminderSettings, eq(reminderSettings.userId, users.id))
    .where(eq(users.id, delivery.userId));
  if (!person?.emailOn) return finish("skipped", "channel_off");
  // Someone who has withdrawn their agreement to the terms hears nothing more from us.
  if (person.consentVersion === null) return finish("skipped", "not_agreed");
  const [reminder] = await db
    .select({ on: reminders.on })
    .from(reminders)
    .where(and(eq(reminders.userId, delivery.userId), eq(reminders.kind, delivery.kind)));
  if (!reminder?.on) return finish("skipped", "reminder_off");
  if (!person.email || !person.emailVerified) return finish("skipped", "no_address");
  const kind = delivery.kind as ReminderKind;
  if (await alreadyDone(db, delivery.userId, kind, delivery.day)) {
    return finish("skipped", "already_done");
  }
  const setUp = emailSetUp(env);
  if (!email || !setUp) return finish("failed", "not_set_up", true);

  const token = encodeURIComponent(person.stopToken);
  const message = reminderEmail({
    kind,
    appUrl: env.APP_BASE_URL,
    stopUrl: `${env.APP_BASE_URL}/stop-reminders?t=${token}`,
    postalAddress: setUp.postalAddress,
    contactEmail: PRIVACY_CONTACT_EMAIL,
  });
  const unknown: SendResult = { ok: false, code: "unknown", again: false, gone: false };
  let giveUp: ReturnType<typeof setTimeout> | undefined;
  const result = await Promise.race([
    email
      .send({
        from: setUp.from,
        to: person.email,
        ...message,
        // Lets a mail program offer its own "unsubscribe" button, which works with one
        // request and no sign-in.
        stopUrl: `${env.APP_BASE_URL}/api/reminders/stop?t=${token}`,
      })
      // Thrown rather than answered, or no answer in time: it may or may not have
      // gone, so it is not tried again.
      .catch(() => unknown),
    new Promise<SendResult>((resolve) => {
      const patience = run.sendTimeout ?? SEND_TIMEOUT;
      giveUp = setTimeout(() => resolve({ ...unknown, code: "no_answer" }), patience);
    }),
  ]);
  clearTimeout(giveUp);

  if (result.ok) return finish("sent");
  if (result.gone) {
    // The address cannot be delivered to. Trying every day would only harm the
    // standing of the address we send from, so email is switched off and the
    // settings page says why.
    await db
      .update(reminderSettings)
      .set({ emailOn: false, emailStopped: "undeliverable", updatedAt: now })
      .where(eq(reminderSettings.userId, delivery.userId));
    return finish("failed", "undeliverable");
  }
  // A refusal of everything is not this reminder's failure: it waits, without using
  // up its tries, until the sender takes mail again or the reminder is too late.
  if (result.again && (result.halt || delivery.attempts < MAX_REMINDER_ATTEMPTS)) {
    return finish("queued", result.code, result.halt);
  }
  return finish("failed", result.code, result.halt);
}

/** True when the check-in a reminder is for has already been done for that day. */
async function alreadyDone(
  db: Db,
  userId: string,
  kind: ReminderKind,
  day: string,
): Promise<boolean> {
  const table = kind === "morning" ? morningCheckIns : eveningReflections;
  const [done] = await db
    .select({ day: table.day })
    .from(table)
    .where(and(eq(table.userId, userId), eq(table.day, day)));
  return done !== undefined;
}

/** Removes delivery records older than they are kept for. Part of the hourly housekeeping. */
export async function forgetOldDeliveries(db: Db, now: Date = new Date()): Promise<number> {
  const removed = await db
    .delete(reminderDeliveries)
    .where(
      and(
        lt(reminderDeliveries.createdAt, new Date(now.getTime() - DELIVERY_RECORD_DAYS * DAY)),
        // Never one still in hand, however old.
        inArray(reminderDeliveries.status, ["sent", "skipped", "failed", "missed"]),
      ),
    )
    .returning({ id: reminderDeliveries.id });
  return removed.length;
}
