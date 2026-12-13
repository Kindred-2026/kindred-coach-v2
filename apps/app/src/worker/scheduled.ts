import { sessions } from "@kindred/db";
import { retryUnfinishedDeletions } from "./account/deletion.ts";
import { expiredSession } from "./auth/session-store.ts";
import { withDb } from "./db.ts";
import type { Bindings } from "./env.ts";
import { describeError, log } from "./log.ts";
import { cloudflareEmail } from "./reminders/email.ts";
import { forgetOldPhoneCodes } from "./reminders/phone.ts";
import { forgetOldDeliveries, sendDueReminders } from "./reminders/run.ts";
import { telnyxSms } from "./reminders/sms.ts";
import { smsSetUp } from "./reminders/store.ts";

/** The schedules in wrangler.jsonc, word for word. */
export const REMINDERS_CRON = "*/5 * * * *";
export const HOUSEKEEPING_CRON = "17 * * * *";

export interface ScheduledOptions {
  /** Which schedule fired. Anything but the reminders schedule runs the housekeeping. */
  cron?: string;
  /**
   * Replaces the network for calls to Auth0 and Telnyx. Tests use this; production
   * leaves it unset.
   */
  fetch?: typeof fetch;
  /** The moment the reminders run is for. Tests set it; production leaves it as the present. */
  now?: Date;
}

/**
 * Runs on the cron schedules in wrangler.jsonc. Each job runs even if another fails;
 * the run as a whole is reported as failed if any of them did.
 */
export async function runScheduled(env: Bindings, options: ScheduledOptions = {}): Promise<void> {
  const fetchImpl = options.fetch ?? fetch;
  let failed = false;

  const job = async (name: string, run: () => Promise<Record<string, number>>) => {
    try {
      log.info(`scheduled.${name}`, await run());
    } catch (err) {
      failed = true;
      log.error("scheduled.failed", { job: name, ...describeError(err) });
    }
  };

  await withDb(env.HYPERDRIVE.connectionString, async (db) => {
    if (options.cron === REMINDERS_CRON) {
      const texts = smsSetUp(env);
      await job("reminders", () =>
        sendDueReminders(db, env, {
          email: cloudflareEmail(env.EMAIL),
          sms: texts ? telnyxSms(fetchImpl, texts.apiKey) : null,
          ...(options.now === undefined ? {} : { now: options.now }),
        }),
      );
      return;
    }
    await job("sessions_purged", async () => {
      const removed = await db
        .delete(sessions)
        .where(expiredSession())
        .returning({ id: sessions.id });
      return { count: removed.length };
    });
    await job("deletions_retried", () => retryUnfinishedDeletions(db, env, fetchImpl));
    await job("reminder_records_forgotten", async () => ({
      count: await forgetOldDeliveries(db),
    }));
    await job("phone_code_records_forgotten", async () => ({
      count: await forgetOldPhoneCodes(db),
    }));
  }).catch((err: unknown) => {
    // Each job logs its own failure. What arrives here is the database refusing the
    // connection before any job began, which would otherwise leave no line in our logs.
    log.error("scheduled.failed", { job: "database", ...describeError(err) });
    throw err;
  });

  if (failed) throw new Error("A scheduled job failed");
}
