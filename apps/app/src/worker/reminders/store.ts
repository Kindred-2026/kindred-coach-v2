import { type Db, reminderSettings, reminders, type User } from "@kindred/db";
import { eq, sql } from "drizzle-orm";
import {
  DEFAULT_REMINDER_TIMES,
  EMAIL_AGREEMENT_VERSION,
  type EmailReadiness,
  REMINDER_KINDS,
  type ReminderSettings,
  type ReminderTime,
} from "../../shared/reminders.ts";
import { nextOccurrence } from "../../shared/zone-time.ts";
import type { Bindings } from "../env.ts";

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
}

/** Why settings were not saved. */
export type SettingsProblem = "agreement_needed" | "email_unavailable";

/** 32 random bytes, written so they can sit in a link. */
function newStopToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

/**
 * Saves a person's reminder settings and works out when each reminder is next due.
 *
 * Switching email on is the moment consent is given, so it needs three things: the
 * app able to send, a confirmed address to send to, and the person having been shown
 * the current agreement wording. Leaving it on, or switching it off, needs none.
 */
export async function saveSettings(
  db: Db,
  user: User,
  input: SettingsToSave,
  readiness: EmailReadiness,
  now: Date,
): Promise<ReminderSettings | SettingsProblem> {
  const problem = await db.transaction(async (tx): Promise<SettingsProblem | null> => {
    // The person's own row, locked, so two saves at once cannot both think they are
    // the first to switch email on.
    await tx.execute(sql`select 1 from users where id = ${user.id} for update`);
    const [existing] = await tx
      .select()
      .from(reminderSettings)
      .where(eq(reminderSettings.userId, user.id));

    const switchingOn = input.email.on && !(existing?.emailOn ?? false);
    if (switchingOn) {
      if (readiness.state !== "ready") return "email_unavailable";
      if (input.email.agreedTo !== EMAIL_AGREEMENT_VERSION) return "agreement_needed";
    }
    const agreement = switchingOn
      ? { emailAgreedAt: now, emailAgreedTo: EMAIL_AGREEMENT_VERSION }
      : {};
    const settings = {
      timeZone: input.timeZone,
      emailOn: input.email.on,
      // Whatever switched it off before, the choice is now the person's own again.
      emailStopped: null,
      ...agreement,
      updatedAt: now,
    };
    // Two statements rather than one "insert or update": the database checks a new
    // row against the table's rules before it notices the row already exists, and a
    // row with email on but no record of agreement is refused, as it should be.
    if (existing) {
      await tx.update(reminderSettings).set(settings).where(eq(reminderSettings.userId, user.id));
    } else {
      await tx
        .insert(reminderSettings)
        .values({ userId: user.id, stopToken: newStopToken(), ...settings });
    }

    for (const kind of REMINDER_KINDS) {
      const { on, at } = input[kind];
      const time = { at, on, nextAt: on ? nextOccurrence(at, input.timeZone, now).at : null };
      await tx
        .insert(reminders)
        .values({ userId: user.id, kind, ...time })
        .onConflictDoUpdate({
          target: [reminders.userId, reminders.kind],
          set: { ...time, updatedAt: now },
        });
    }
    return null;
  });
  return problem ?? readSettings(db, user.id);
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
