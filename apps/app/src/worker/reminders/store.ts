import {
  type Db,
  type Phone,
  phones,
  reminderDeliveries,
  reminderSettings,
  reminders,
  type User,
} from "@kindred/db";
import { and, eq, gt, type SQL, sql } from "drizzle-orm";
import { E164_NORTH_AMERICA } from "../../shared/phone.ts";
import {
  DEFAULT_REMINDER_TIMES,
  EMAIL_AGREEMENT_VERSION,
  type EmailReadiness,
  REMINDER_KINDS,
  type ReminderSettings,
  type ReminderTime,
  SMS_AGREEMENT_VERSION,
  type SmsReadiness,
} from "../../shared/reminders.ts";
import { nextOccurrence } from "../../shared/zone-time.ts";
import type { Bindings } from "../env.ts";
import { isTelnyxPublicKey } from "./sms.ts";

/** A value left as it came in wrangler.jsonc, which means nobody has set it. */
const unset = (value: string | undefined) =>
  value === undefined || value.trim() === "" || value === "replace-me";

/**
 * What the app needs before it may send anyone an email: the binding that sends, an
 * address to send from, and a mailing address to put in every message (the law asks
 * for one). Null when any is missing, and then email reminders cannot be switched on.
 */
export function emailSetUp(env: Bindings): { from: string; postalAddress: string } | null {
  if (!env.EMAIL || unset(env.EMAIL_FROM) || unset(env.POSTAL_ADDRESS)) return null;
  return { from: env.EMAIL_FROM.trim(), postalAddress: env.POSTAL_ADDRESS.trim() };
}

/** Whether email reminders can be sent for this person, and where they would go. */
export function emailReadiness(
  user: Pick<User, "email" | "emailVerified">,
  env: Bindings,
): EmailReadiness {
  const setUp = emailSetUp(env);
  const state = !setUp
    ? "not_set_up"
    : !user.email
      ? "no_address"
      : !user.emailVerified
        ? "unconfirmed"
        : "ready";
  return { address: user.email, state, postalAddress: setUp?.postalAddress ?? null };
}

export interface SmsSetUp {
  apiKey: string;
  /** The number texts come from. */
  from: string;
  /** Telnyx's public key, which webhooks are checked against. */
  publicKey: string;
  postalAddress: string;
}

/**
 * What the app needs before it may text anyone: the key to Telnyx, the number to send
 * from, the key that proves a webhook is Telnyx's (without it a reply of STOP could
 * not be acted on), and a mailing address to show where consent is asked. Null when
 * any is missing or is not what it should be, and then text messages cannot be
 * switched on.
 */
export function smsSetUp(env: Bindings): SmsSetUp | null {
  const { TELNYX_API_KEY, SMS_FROM, TELNYX_PUBLIC_KEY, POSTAL_ADDRESS } = env;
  if (TELNYX_API_KEY === undefined || unset(TELNYX_API_KEY)) return null;
  if (unset(SMS_FROM) || unset(TELNYX_PUBLIC_KEY) || unset(POSTAL_ADDRESS)) return null;
  const setUp = {
    apiKey: TELNYX_API_KEY.trim(),
    from: SMS_FROM.trim(),
    publicKey: TELNYX_PUBLIC_KEY.trim(),
    postalAddress: POSTAL_ADDRESS.trim(),
  };
  if (!E164_NORTH_AMERICA.test(setUp.from) || !isTelnyxPublicKey(setUp.publicKey)) return null;
  return setUp;
}

/** Whether text-message reminders can be sent for this person, and where they would go. */
export function smsReadiness(
  phone: Pick<Phone, "number" | "confirmedAt"> | undefined,
  env: Bindings,
): SmsReadiness {
  const setUp = smsSetUp(env);
  const number = phone?.number ?? null;
  const confirmed = phone?.confirmedAt != null;
  const state = !setUp
    ? "not_set_up"
    : number === null
      ? "no_phone"
      : !confirmed
        ? "unconfirmed"
        : "ready";
  return {
    number,
    confirmed,
    state,
    from: setUp?.from ?? null,
    postalAddress: setUp?.postalAddress ?? null,
  };
}

/** A person's settings, or what the page starts from when they have never saved any. */
export async function readSettings(db: Db, userId: string): Promise<ReminderSettings> {
  const [settings] = await db
    .select()
    .from(reminderSettings)
    .where(eq(reminderSettings.userId, userId));
  const times = await db.select().from(reminders).where(eq(reminders.userId, userId));
  const time = (kind: (typeof REMINDER_KINDS)[number]): ReminderTime => {
    const row = times.find((t) => t.kind === kind);
    return row ? { on: row.on, at: row.at } : { on: false, at: DEFAULT_REMINDER_TIMES[kind] };
  };
  return {
    timeZone: settings?.timeZone ?? null,
    morning: time("morning"),
    evening: time("evening"),
    email: {
      on: settings?.emailOn ?? false,
      stopped: (settings?.emailStopped ?? null) as ReminderSettings["email"]["stopped"],
    },
    sms: {
      on: settings?.smsOn ?? false,
      stopped: (settings?.smsStopped ?? null) as ReminderSettings["sms"]["stopped"],
    },
  };
}

export interface SettingsToSave {
  timeZone: string;
  morning: ReminderTime;
  evening: ReminderTime;
  email: {
    on: boolean;
    /** The version of the agreement wording the person was shown, when switching on. */
    agreedTo?: string | undefined;
  };
  /**
   * Left out by a page that knows nothing of text messages, such as one loaded before
   * they existed. Text messages are then left exactly as they are.
   */
  sms?:
    | {
        on: boolean;
        /** The same, for the text-message wording. */
        agreedTo?: string | undefined;
        /**
         * The mobile number that wording named, as the server gave it. Needed when
         * switching on, and looked at only then.
         */
        number?: string | undefined;
      }
    | undefined;
}

/** Why settings were not saved. */
export type SettingsProblem =
  | "agreement_needed"
  | "email_unavailable"
  | "sms_agreement_needed"
  | "sms_number_changed"
  | "sms_unavailable";

/** 32 random bytes, written as 64 letters and digits so they can sit in a link. */
function newStopToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Saves a person's reminder settings and works out when each reminder is next due.
 *
 * Switching email on is the moment consent is given, so it needs three things: the
 * app able to send, a confirmed address to send to, and the person having been shown
 * the current agreement wording. Leaving it on, or switching it off, needs none.
 * Text messages are the same, each with its own wording and its own record: the app
 * able to text, a confirmed phone number, and the current text-message wording. That
 * wording names the number that will be texted, so the agreement must name it too, and
 * it must be the number confirmed now: a page left open while the number was changed
 * somewhere else would otherwise record agreement to wording about another number. A
 * save that says nothing about text messages leaves them as they are.
 */
export async function saveSettings(
  db: Db,
  user: User,
  input: SettingsToSave,
  readiness: EmailReadiness,
  /** Whether this copy of the app is able to send text messages at all. */
  canText: boolean,
  now: Date,
): Promise<ReminderSettings | SettingsProblem> {
  const problem = await db.transaction(async (tx): Promise<SettingsProblem | null> => {
    // The person's own row, locked, so two saves at once cannot both think they are
    // the first to switch email on. This kind of lock still lets the reminder job
    // add its delivery rows for the person, so the two never wait on each other.
    await tx.execute(sql`select 1 from users where id = ${user.id} for no key update`);
    // Locked as well: the link in an email switches email off in this row without
    // going through the lock above, and must not be overwritten by a save that read
    // the row just before.
    const [existing] = await tx
      .select()
      .from(reminderSettings)
      .where(eq(reminderSettings.userId, user.id))
      .for("update");

    const switchingOn = input.email.on && !(existing?.emailOn ?? false);
    if (switchingOn) {
      if (readiness.state !== "ready") return "email_unavailable";
      if (input.email.agreedTo !== EMAIL_AGREEMENT_VERSION) return "agreement_needed";
    }
    const agreement = switchingOn
      ? { emailAgreedAt: now, emailAgreedTo: EMAIL_AGREEMENT_VERSION }
      : {};

    const textsOn = input.sms?.on === true && !(existing?.smsOn ?? false);
    if (textsOn) {
      // Read under the lock on the person's row: giving, confirming and removing a
      // number all hold it too, so the number cannot change between this and the save.
      const [phone] = await tx.select().from(phones).where(eq(phones.userId, user.id));
      if (!canText || !phone?.confirmedAt) return "sms_unavailable";
      if (input.sms?.agreedTo !== SMS_AGREEMENT_VERSION) return "sms_agreement_needed";
      if (input.sms.number !== phone.number) return "sms_number_changed";
    }
    const texts =
      input.sms === undefined
        ? {}
        : {
            smsOn: input.sms.on,
            // Unlike email's, this notice stays until texts are switched back on: after
            // a reply of STOP the person has something to do first (text START), and the
            // page must go on saying so however often the times are saved meanwhile.
            ...(input.sms.on ? { smsStopped: null } : {}),
            ...(textsOn ? { smsAgreedAt: now, smsAgreedTo: SMS_AGREEMENT_VERSION } : {}),
          };

    const settings = {
      timeZone: input.timeZone,
      emailOn: input.email.on,
      // Whatever switched it off before, the choice is now the person's own again.
      emailStopped: null,
      ...agreement,
      ...texts,
      updatedAt: now,
    };
    // Two statements rather than one "insert or update": the database checks a new
    // row against the table's rules before it notices the row already exists, and a
    // row with email or texts on but no record of agreement is refused, as it should be.
    if (existing) {
      await tx.update(reminderSettings).set(settings).where(eq(reminderSettings.userId, user.id));
    } else {
      await tx
        .insert(reminderSettings)
        .values({ userId: user.id, stopToken: newStopToken(), ...settings });
    }

    const before = await tx
      .select()
      .from(reminders)
      .where(eq(reminders.userId, user.id))
      .for("update");
    for (const kind of REMINDER_KINDS) {
      const { on, at } = input[kind];
      const was = before.find((row) => row.kind === kind);
      // Left exactly as it was: its next time stands. Working it out again from now
      // would skip one that has just come due and is waiting for the job's next run.
      if (was && was.on === on && was.at === at && existing?.timeZone === input.timeZone) {
        continue;
      }
      const time = { at, on, nextAt: on ? nextOccurrence(at, input.timeZone, now).at : null };
      await tx
        .insert(reminders)
        .values({ userId: user.id, kind, ...time })
        .onConflictDoUpdate({
          target: [reminders.userId, reminders.kind],
          set: { ...time, updatedAt: now },
        });
      // One still waiting to be sent was for the old time, or for a reminder that is
      // now off. Removing it also leaves the day free for one at the new time. A text
      // that may already have gone is kept instead, so its day stays taken.
      const waiting = and(
        eq(reminderDeliveries.userId, user.id),
        eq(reminderDeliveries.kind, kind),
        eq(reminderDeliveries.status, "queued"),
      );
      await setAsideTriedTexts(tx, waiting, now);
      await tx.delete(reminderDeliveries).where(waiting);
    }
    return null;
  });
  return problem ?? readSettings(db, user.id);
}

/**
 * Before waiting reminders are removed: marks those among them that are texts already
 * tried as not to be sent, so that they are kept.
 *
 * A text goes back to waiting when Telnyx gave no clear answer, and it may then already
 * have gone. Asking again is safe only because the same row, and so the same key, is
 * used. Were the row removed, the day would be free for a new one, with a new key, and
 * the person could get two texts for one day. Kept, the row holds the day.
 *
 * Any text with a try behind it is kept, whatever its last answer was: a later try
 * overwrites the reason, so the reason cannot say whether an earlier answer was lost.
 * The cost is that a text plainly turned away once ("not now") is not planned again
 * that day. A try that met a refusal of everything is not counted (see `finish` in
 * `run.ts`), and rightly: that answer is a plain "no", so nothing has gone. An email
 * waits only after a plain "no", so email needs none of this.
 */
export async function setAsideTriedTexts(
  tx: Pick<Db, "update">,
  /** Which waiting reminders are about to be removed. */
  among: SQL | undefined,
  now: Date,
): Promise<void> {
  await tx
    .update(reminderDeliveries)
    .set({ status: "skipped", reason: "changed", updatedAt: now })
    .where(
      and(
        among,
        eq(reminderDeliveries.channel, "sms"),
        eq(reminderDeliveries.status, "queued"),
        gt(reminderDeliveries.attempts, 0),
      ),
    );
}

/**
 * Switches email reminders off for whoever holds this link. True when the link is a
 * real one, whether or not email was still on: following it twice is not a mistake.
 */
export async function stopEmailByLink(db: Db, token: string, now: Date): Promise<boolean> {
  const stopped = await db
    .update(reminderSettings)
    .set({
      emailOn: false,
      emailStopped: sql`case when ${reminderSettings.emailOn} then 'link' else ${reminderSettings.emailStopped} end`,
      updatedAt: now,
    })
    .where(eq(reminderSettings.stopToken, token))
    .returning({ userId: reminderSettings.userId });
  return stopped.length > 0;
}
