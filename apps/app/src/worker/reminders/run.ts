import {
  type Db,
  eveningReflections,
  morningCheckIns,
  phones,
  reminderDeliveries,
  reminderSettings,
  reminders,
  users,
} from "@kindred/db";
import { and, asc, eq, inArray, lt, lte, sql } from "drizzle-orm";
import { CONSENT_VERSION, PRIVACY_CONTACT_EMAIL } from "../../shared/legal.ts";
import {
  DELIVERY_RECORD_DAYS,
  MAX_REMINDER_ATTEMPTS,
  REMINDER_CHANNELS,
  REMINDER_GRACE_MINUTES,
  type ReminderChannel,
  type ReminderKind,
  reminderEmail,
  reminderText,
} from "../../shared/reminders.ts";
import { dayAskedFor, nextOccurrence } from "../../shared/zone-time.ts";
import type { Bindings } from "../env.ts";
import { describeError, log } from "../log.ts";
import type { EmailSender, SendResult } from "./email.ts";
import { SMS_NO_CLEAR_ANSWER, type SmsSender } from "./sms.ts";
import { emailSetUp, smsSetUp } from "./store.ts";

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

/** How many due reminders are taken in one step, and how many steps one run may take. */
const PLAN_BATCH = 100;
const PLAN_BATCHES = 20;
/** The most messages one run sends by each route. The next run, minutes later, carries on. */
const SENDS_PER_RUN = 500;
/**
 * Emails refused as suppressed, one after another, that are taken to mean the sender's
 * own address is suppressed rather than each recipient's. One alone may be a single
 * person's address; two in a row stop email for the rest of the run, so a suppressed
 * sender fails only that many reminders per run instead of every one waiting.
 */
export const SUPPRESSED_IN_A_ROW = 2;
/**
 * A run stops taking new work after this long, so it has ended before the next begins.
 * Each route may spend its own share of it sending, and no more (see `sendDueReminders`).
 */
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
  /** Sends the text messages. Null when text messages have not been set up. */
  sms: SmsSender | null;
  /** How long one message may take, in milliseconds. Tests shorten it. */
  sendTimeout?: number;
  /** How long the run may go on taking new work, in milliseconds. Tests shorten it. */
  budget?: number;
}

/**
 * One run of the reminder job, every few minutes.
 *
 * It works in three steps, each safe to repeat and safe to run twice at once, because
 * the platform may run a job late, twice, or not at all:
 *
 *  1. Plan. Each reminder whose time has come gets a delivery row for each route the
 *     person has on (email, text message), and its next time is moved to the next one
 *     still to come, in one transaction. The row's unique key is what makes a second
 *     reminder for the same day by the same route impossible.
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
  const budget = run.budget ?? RUN_BUDGET;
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

  // The oldest of what is waiting, taken route by route: were they taken together, a
  // long queue for a route whose sender is in trouble would fill the run, and the other
  // route's reminders would wait behind it until they were too late.
  const waiting: { id: string; channel: string; dueAt: Date }[] = [];
  for (const channel of REMINDER_CHANNELS) {
    const queued = await db
      .select({
        id: reminderDeliveries.id,
        channel: reminderDeliveries.channel,
        dueAt: reminderDeliveries.dueAt,
      })
      .from(reminderDeliveries)
      .where(
        and(
          eq(reminderDeliveries.status, "queued"),
          eq(reminderDeliveries.channel, channel),
          lte(reminderDeliveries.dueAt, now),
        ),
      )
      .orderBy(asc(reminderDeliveries.dueAt))
      .limit(SENDS_PER_RUN);
    waiting.push(...queued);
  }
  waiting.sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime());

  // One at a time: the run has a single database connection, which takes one query at
  // a time. At a few hundred people that is seconds of work.
  //
  // Each route with something waiting has its own share of the run: an equal part of
  // the time and of the sends. A sender that has stopped answering costs the whole of
  // `SEND_TIMEOUT` for every message, and a put-back text is the oldest thing waiting
  // on the next run too. Without a share of its own, one route in that state would
  // use up run after run, and the other route's reminders would never be reached.
  // A route with nothing waiting takes no share, so the other has the whole run.
  const halted = new Set<string>();
  const routes = Math.max(1, new Set(waiting.map((delivery) => delivery.channel)).size);
  const share = { time: budget / routes, sends: Math.floor(SENDS_PER_RUN / routes) };
  const used = new Map<string, { time: number; sends: number }>();
  let suppressedInARow = 0;
  for (const { id, channel } of waiting) {
    if (Date.now() - started > budget) break;
    if (halted.has(channel)) continue;
    const mine = used.get(channel) ?? { time: 0, sends: 0 };
    used.set(channel, mine);
    if (mine.sends >= share.sends || mine.time >= share.time) continue;
    mine.sends += 1;
    const before = Date.now();
    const { outcome, halt, reason } = await deliver(db, env, run, id, now);
    mine.time += Date.now() - before;
    if (outcome) counts[outcome] += 1;
    // A suppression cannot say whose address it is. Several in a row point at the
    // sender's own address, which would refuse everything else the same way.
    if (channel === "email" && outcome && outcome !== "skipped") {
      suppressedInARow = reason === "suppressed" ? suppressedInARow + 1 : 0;
      if (suppressedInARow >= SUPPRESSED_IN_A_ROW) {
        log.error("reminders.email_sender_suppressed", { inARow: suppressedInARow });
        halted.add(channel);
      }
    }
    // The sender is refusing everything. What is left for it waits for the next run,
    // and is given up on if that goes on past the time a reminder is still useful.
    // The other route has its own sender, and carries on.
    if (halt) halted.add(channel);
    if (halted.size === REMINDER_CHANNELS.length) break;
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
          smsOn: reminderSettings.smsOn,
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
        const routes: ReminderChannel[] = [];
        if (row.emailOn) routes.push("email");
        if (row.smsOn) routes.push("sms");
        for (const channel of routes) {
          const added = await tx
            .insert(reminderDeliveries)
            .values({
              userId: row.userId,
              kind: row.kind,
              day,
              channel,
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
): Promise<{
  outcome: Outcome | null;
  halt?: boolean | undefined;
  reason?: string | undefined;
}> {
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
      .set({
        status,
        reason: reason ?? null,
        // Put back after a refusal of everything: that was a plain "no" to every
        // message, not a try of this one, so the try counted above is given back.
        ...(status === "queued" && halt
          ? { attempts: sql`${reminderDeliveries.attempts} - 1` }
          : {}),
        updatedAt: now,
      })
      .where(mine);
    if (status === "failed") log.warn("reminders.failed", { deliveryId: id, reason });
    const outcome: Outcome = status === "queued" ? "put_back" : status;
    return { outcome, halt, reason };
  };

  const byText = delivery.channel === "sms";
  // Read at the last moment: the person may have switched reminders off, lost their
  // confirmed address or phone number, or done the check-in since this was planned.
  const [person] = await db
    .select({
      email: users.email,
      emailVerified: users.emailVerified,
      consentVersion: users.consentVersion,
      emailOn: reminderSettings.emailOn,
      smsOn: reminderSettings.smsOn,
      stopToken: reminderSettings.stopToken,
      phone: phones.number,
      phoneConfirmedAt: phones.confirmedAt,
    })
    .from(users)
    .innerJoin(reminderSettings, eq(reminderSettings.userId, users.id))
    .leftJoin(phones, eq(phones.userId, users.id))
    .where(eq(users.id, delivery.userId));
  const on = byText ? person?.smsOn : person?.emailOn;
  if (!person || !on) return finish("skipped", "channel_off");
  // Someone who has withdrawn their agreement to the terms, or not yet agreed to the
  // terms as they stand now, hears nothing more from us until they agree. The app asks
  // them to the next time they open it.
  if (person.consentVersion !== CONSENT_VERSION) return finish("skipped", "not_agreed");
  const [reminder] = await db
    .select({ on: reminders.on })
    .from(reminders)
    .where(and(eq(reminders.userId, delivery.userId), eq(reminders.kind, delivery.kind)));
  if (!reminder?.on) return finish("skipped", "reminder_off");
  // Only ever to an address or a number the person has confirmed is theirs.
  const phone = person.phoneConfirmedAt ? person.phone : null;
  const address = person.emailVerified ? person.email : null;
  if (byText ? !phone : !address) return finish("skipped", byText ? "no_number" : "no_address");
  const kind = delivery.kind as ReminderKind;
  if (await alreadyDone(db, delivery.userId, kind, delivery.day)) {
    return finish("skipped", "already_done");
  }

  let send: Promise<SendResult>;
  // What to make of a send that threw, and of one that gave no answer in time.
  let unknown: SendResult;
  let noAnswer: SendResult;
  if (byText) {
    const setUp = smsSetUp(env);
    if (!run.sms || !setUp || !phone) return finish("failed", "not_set_up", true);
    // It may or may not have gone. Trying again is safe for a text, and only because
    // of the key below: Telnyx sends one text per key however often it is asked.
    unknown = SMS_NO_CLEAR_ANSWER;
    noAnswer = SMS_NO_CLEAR_ANSWER;
    send = run.sms.send({
      from: setUp.from,
      to: phone,
      text: reminderText({ kind, appUrl: env.APP_BASE_URL }),
      // This delivery's own id: the same on every try, and never another's.
      key: delivery.id,
    });
  } else {
    const setUp = emailSetUp(env);
    if (!run.email || !setUp || !address) return finish("failed", "not_set_up", true);

    const token = encodeURIComponent(person.stopToken);
    const message = reminderEmail({
      kind,
      appUrl: env.APP_BASE_URL,
      stopUrl: `${env.APP_BASE_URL}/stop-reminders?t=${token}`,
      postalAddress: setUp.postalAddress,
      contactEmail: PRIVACY_CONTACT_EMAIL,
    });
    // It may or may not have gone, so it is not tried again.
    unknown = { ok: false, code: "unknown", again: false, gone: false };
    noAnswer = { ...unknown, code: "no_answer" };
    send = run.email.send({
      from: setUp.from,
      to: address,
      ...message,
      // Lets a mail program offer its own "unsubscribe" button, which works with one
      // request and no sign-in.
      stopUrl: `${env.APP_BASE_URL}/api/reminders/stop?t=${token}`,
    });
  }

  let giveUp: ReturnType<typeof setTimeout> | undefined;
  const result = await Promise.race([
    send.catch(() => unknown),
    new Promise<SendResult>((resolve) => {
      const patience = run.sendTimeout ?? SEND_TIMEOUT;
      giveUp = setTimeout(() => resolve(noAnswer), patience);
    }),
  ]);
  clearTimeout(giveUp);

  if (result.ok) return finish("sent");
  if (result.gone) {
    // The address or the number cannot be delivered to. Trying every day would only
    // harm the standing of the address or number we send from, so that route is
    // switched off and the settings page says why. For a text there are two reasons,
    // and the page tells them apart: the phone replied STOP, or the number is no good.
    //
    // Only while that address or number is still the person's. They may have given a
    // new one while this send was waiting for its answer, and a refusal of the old one
    // says nothing about it.
    const off = byText
      ? {
          smsOn: false,
          smsStopped: result.code === "stopped_by_reply" ? "reply" : "undeliverable",
        }
      : { emailOn: false, emailStopped: "undeliverable" };
    await db.transaction(async (tx) => {
      // Changing the address (signing in) or the number takes this same lock first.
      const [current] = await tx
        .select({
          email: users.email,
          emailVerified: users.emailVerified,
          phone: phones.number,
          phoneConfirmedAt: phones.confirmedAt,
        })
        .from(users)
        .leftJoin(phones, eq(phones.userId, users.id))
        .where(eq(users.id, delivery.userId))
        .for("no key update", { of: users });
      const same = byText
        ? current?.phoneConfirmedAt != null && current.phone === phone
        : current?.emailVerified === true && current.email === address;
      if (!same) return;
      await tx
        .update(reminderSettings)
        .set({ ...off, updatedAt: now })
        .where(eq(reminderSettings.userId, delivery.userId));
    });
    return finish("failed", byText ? result.code : "undeliverable");
  }
  // A refusal of everything is not this reminder's failure: it waits, without using
  // up its tries (`finish` gives this one back), until the sender takes messages again
  // or the reminder is too late.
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
