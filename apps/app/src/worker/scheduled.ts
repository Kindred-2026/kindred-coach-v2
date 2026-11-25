import { sessions } from "@kindred/db";
import { retryUnfinishedDeletions } from "./account/deletion.ts";
import { expiredSession } from "./auth/session-store.ts";
import { withDb } from "./db.ts";
import type { Bindings } from "./env.ts";
import { describeError, log } from "./log.ts";

export interface ScheduledOptions {
  /** Replaces the network for calls to Auth0. Tests use this; production leaves it unset. */
  fetch?: typeof fetch;
}

/**
 * Runs on the cron schedule in wrangler.jsonc. Each job runs even if another fails;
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
    await job("sessions_purged", async () => {
      const removed = await db
        .delete(sessions)
        .where(expiredSession())
        .returning({ id: sessions.id });
      return { count: removed.length };
    });
    await job("deletions_retried", () => retryUnfinishedDeletions(db, env, fetchImpl));
  });

  if (failed) throw new Error("A scheduled job failed");
}
