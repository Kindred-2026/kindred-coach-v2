import { type Db, phoneCodesSent, phones, reminderDeliveries, reminderSettings } from "@kindred/db";
import { and, asc, count, eq, gt, inArray, lte, sql } from "drizzle-orm";
import {
  PHONE_CODE_MINUTES,
  PHONE_CODE_TRIES,
  PHONE_CODES_PER_DAY,
  PHONE_CODES_PER_HOUR,
  PHONE_CODES_PER_NUMBER_PER_DAY,
} from "../../shared/reminders.ts";
import { setAsideTriedTexts } from "./store.ts";

/*
 * A person's phone number for text-message reminders, and the code that proves the
 * phone is theirs. Nothing here writes a log line: a number and a code are exactly the
 * things the logs must never hold.
 */

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const utf8 = new TextEncoder();

const toHex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");

function fromHex(text: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(text.length / 2);
  for (let i = 0; i < bytes.length; i++)
    bytes[i] = Number.parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

/**
 * A key made from the app's own secret. The label makes it a different key from any
 * other made from that secret, so what is stored for one purpose is no use for another.
 */
async function keyFor(secret: string, label: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", utf8.encode(secret), "HKDF", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: utf8.encode(label) },
    base,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign", "verify"],
  );
}

/**
 * The key the stored form of a code is made with. Without a key, someone who read the
 * database could work a 6-digit code out from its stored form in a moment by trying
 * all million.
 */
const codeKey = (secret: string) => keyFor(secret, "phone-code/v1");

/**
 * What stands for a phone number in the record of codes sent: the same for the same
 * number, and no way back to the number without the app's secret. So the record can
 * outlast the number being removed without the number being kept.
 */
async function numberKeyOf(secret: string, number: string): Promise<string> {
  const key = await keyFor(secret, "phone-number/v1");
  return toHex(await crypto.subtle.sign("HMAC", key, utf8.encode(number)));
}

/** A code together with whose it is and which number it was sent to. */
const bound = (userId: string, number: string, code: string) =>
  utf8.encode(`${userId}|${number}|${code}`);

/** Six digits, every one of the million as likely as any other. */
function newCode(): string {
  const box = new Uint32Array(1);
  // The largest multiple of a million that fits. A draw at or above it is thrown
  // away and drawn again: keeping it would make the low codes slightly more likely.
  const limit = Math.floor(2 ** 32 / 1_000_000) * 1_000_000;
  do crypto.getRandomValues(box);
  while ((box[0] as number) >= limit);
  return String((box[0] as number) % 1_000_000).padStart(6, "0");
}

/** The person's own row, held so two requests of theirs at once take turns. */
const takeTurns = (tx: Pick<Db, "execute">, userId: string) =>
  tx.execute(sql`select 1 from users where id = ${userId} for no key update`);

/**
 * Takes away the texts still waiting to go to these people: they were for a number now
 * gone or stopped. One that has been tried may already have gone, so it is kept, marked
 * as not to be sent, and its day stays taken (see `setAsideTriedTexts`).
 */
async function dropQueuedTexts(
  tx: Pick<Db, "update" | "delete">,
  userIds: string[],
  now: Date,
): Promise<void> {
  const waiting = and(
    inArray(reminderDeliveries.userId, userIds),
    eq(reminderDeliveries.channel, "sms"),
    eq(reminderDeliveries.status, "queued"),
  );
  await setAsideTriedTexts(tx, waiting, now);
  await tx.delete(reminderDeliveries).where(waiting);
}

export async function readPhone(db: Db, userId: string) {
  const [phone] = await db.select().from(phones).where(eq(phones.userId, userId));
  return phone;
}

/**
 * Stores a number as the person's, not yet confirmed, and makes the code to text to
 * it. Any earlier number, any earlier code and text-message reminders themselves are
 * switched off by this: reminders go only to a number that has been confirmed.
 *
 * Answers `too_many_codes`, changing nothing, when sending one more would pass a
 * limit. The send is counted here, before the text is handed over, so a text that
 * then fails still counts. What is counted is kept apart from the number itself (see
 * `phone_codes_sent`), so removing a number or giving another does not start the
 * limits afresh.
 */
export async function startPhoneCheck(
  db: Db,
  userId: string,
  number: string,
  secret: string,
  now: Date,
): Promise<{ code: string } | "too_many_codes"> {
  const code = newCode();
  const codeHash = toHex(
    await crypto.subtle.sign("HMAC", await codeKey(secret), bound(userId, number, code)),
  );
  const numberKey = await numberKeyOf(secret, number);
  return db.transaction(async (tx) => {
    await takeTurns(tx, userId);
    // And one request at a time for any one number, whoever is asking, so that two
    // accounts asking together cannot both be the last one allowed.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${numberKey}, 0))`);

    const dayAgo = new Date(now.getTime() - DAY);
    const hourAgo = new Date(now.getTime() - HOUR);
    const mine = await tx
      .select({ sentAt: phoneCodesSent.sentAt })
      .from(phoneCodesSent)
      .where(and(eq(phoneCodesSent.userId, userId), gt(phoneCodesSent.sentAt, dayAgo)));
    if (mine.length >= PHONE_CODES_PER_DAY) return "too_many_codes";
    const thisHour = mine.filter((sent) => sent.sentAt > hourAgo);
    if (thisHour.length >= PHONE_CODES_PER_HOUR) return "too_many_codes";
    const [toNumber] = await tx
      .select({ count: count() })
      .from(phoneCodesSent)
      .where(and(eq(phoneCodesSent.numberKey, numberKey), gt(phoneCodesSent.sentAt, dayAgo)));
    if ((toNumber?.count ?? 0) >= PHONE_CODES_PER_NUMBER_PER_DAY) return "too_many_codes";
    await tx.insert(phoneCodesSent).values({ userId, numberKey, sentAt: now });

    const [existing] = await tx
      .select({ number: phones.number })
      .from(phones)
      .where(eq(phones.userId, userId))
      .for("update");
    const phone = {
      number,
      confirmedAt: null,
      codeHash,
      codeExpiresAt: new Date(now.getTime() + PHONE_CODE_MINUTES * MINUTE),
      codeTries: 0,
      updatedAt: now,
    };
    if (existing) await tx.update(phones).set(phone).where(eq(phones.userId, userId));
    else await tx.insert(phones).values({ userId, ...phone });

    await tx
      .update(reminderSettings)
      .set({
        smsOn: false,
        // A notice about the old number says nothing about a new one.
        ...(existing?.number === number ? {} : { smsStopped: null }),
        updatedAt: now,
      })
      .where(eq(reminderSettings.userId, userId));
    await dropQueuedTexts(tx, [userId], now);
    return { code };
  });
}

/**
 * Checks the code a person typed against the one texted to their number.
 *
 * `too_many_tries` is a wrong code that was also the last try allowed: the code is
 * destroyed, so that nobody can keep guessing at it. `code_expired` means there is no
 * code to check against: none was asked for, it ran out of time or of tries, or it
 * has already been used.
 */
export async function confirmPhone(
  db: Db,
  userId: string,
  code: string,
  secret: string,
  now: Date,
): Promise<"confirmed" | "wrong_code" | "too_many_tries" | "code_expired"> {
  const key = await codeKey(secret);
  return db.transaction(async (tx) => {
    await takeTurns(tx, userId);
    const mine = eq(phones.userId, userId);
    const [phone] = await tx.select().from(phones).where(mine).for("update");
    if (!phone?.codeHash || !phone.codeExpiresAt) return "code_expired";
    if (phone.codeExpiresAt <= now) return "code_expired";

    const spent = { codeHash: null, codeExpiresAt: null, codeTries: 0, updatedAt: now };
    // Compared by the platform's own check, which takes the same time whether the
    // first character differs or the last, so the time taken gives nothing away.
    const right = await crypto.subtle.verify(
      "HMAC",
      key,
      fromHex(phone.codeHash),
      bound(userId, phone.number, code),
    );
    if (right) {
      await tx
        .update(phones)
        .set({ ...spent, confirmedAt: now })
        .where(mine);
      return "confirmed";
    }
    if (phone.codeTries + 1 >= PHONE_CODE_TRIES) {
      await tx.update(phones).set(spent).where(mine);
      return "too_many_tries";
    }
    await tx
      .update(phones)
      .set({ codeTries: phone.codeTries + 1, updatedAt: now })
      .where(mine);
    return "wrong_code";
  });
}

/**
 * Removes a person's number, and with it text-message reminders and any text still
 * waiting to go. The record of codes sent to it stays for its day: it holds no number
 * (see `numberKeyOf`), and without it removing a number and adding it again would
 * start the limits afresh.
 */
export async function removePhone(db: Db, userId: string, now: Date): Promise<void> {
  await db.transaction(async (tx) => {
    await takeTurns(tx, userId);
    await tx.delete(phones).where(eq(phones.userId, userId));
    await tx
      .update(reminderSettings)
      .set({ smsOn: false, smsStopped: null, updatedAt: now })
      .where(eq(reminderSettings.userId, userId));
    await dropQueuedTexts(tx, [userId], now);
  });
}

/**
 * Removes the record of each code sent once it is a day old, which is as far back as
 * any limit looks. Part of the hourly housekeeping.
 */
export async function forgetOldPhoneCodes(db: Db, now: Date = new Date()): Promise<number> {
  const removed = await db
    .delete(phoneCodesSent)
    .where(lte(phoneCodesSent.sentAt, new Date(now.getTime() - DAY)))
    .returning({ id: phoneCodesSent.id });
  return removed.length;
}

/**
 * A phone replied STOP. Text-message reminders are switched off for every account
 * that has confirmed that number, because the phone company now blocks our texts to it
 * whichever account they are for. An account that only typed the number in has texts
 * off already, and is not told: it must not learn what somebody else's phone does. Its
 * texts still waiting to go to the number are taken away all the same.
 *
 * The reason is kept with a person's reminder settings, and someone who has given a
 * number but never saved any settings has no such row: for them nothing is recorded
 * here. Nothing of theirs was on. If they switch texts on later, the first one is
 * refused by Telnyx and the reason is recorded then (see `deliver` in `run.ts`).
 *
 * Answers how many accounts' settings this changed. An account that was already off,
 * for this reason, is not counted: Telnyx sends an event again when it is not sure it
 * was heard.
 */
export async function stopTextsTo(db: Db, number: string, now: Date): Promise<number> {
  return db.transaction(async (tx) => {
    // Held until this is done, so that a person replacing this number meanwhile goes
    // either before (and is no longer matched here) or after (and their new number's
    // settings are their own again). Without it, the old number's STOP could switch
    // texts off for the new one.
    const people = await tx
      .select({ userId: phones.userId, confirmedAt: phones.confirmedAt })
      .from(phones)
      .where(eq(phones.number, number))
      // Always in the same order, so two events for one number cannot wait on each other.
      .orderBy(asc(phones.userId))
      .for("update");
    const ids = people.map((person) => person.userId);
    if (ids.length === 0) return 0;
    // Only someone who has shown the phone is theirs is told that it replied STOP.
    // An account that merely typed the number has texts off already, and must not be
    // able to watch for what somebody else's phone does.
    const proven = people.filter((person) => person.confirmedAt !== null).map((p) => p.userId);
    if (proven.length === 0) return 0;
    const changed = await tx
      .update(reminderSettings)
      .set({ smsOn: false, smsStopped: "reply", updatedAt: now })
      .where(
        and(
          inArray(reminderSettings.userId, proven),
          sql`(${reminderSettings.smsOn} or ${reminderSettings.smsStopped} is distinct from 'reply')`,
        ),
      )
      .returning({ userId: reminderSettings.userId });
    await dropQueuedTexts(tx, ids, now);
    return changed.length;
  });
}
