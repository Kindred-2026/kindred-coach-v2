import { sessions } from "@kindred/db";
import { expiredSession } from "./auth/session-store.ts";
import { withDb } from "./db.ts";
import type { Bindings } from "./env.ts";
import { describeError, log } from "./log.ts";

/** Runs on the cron schedule in wrangler.jsonc. */
export async function runScheduled(env: Bindings): Promise<void> {
  try {
    const removed = await withDb(env.HYPERDRIVE.connectionString, (db) =>
      db.delete(sessions).where(expiredSession()).returning({ id: sessions.id }),
    );
    log.info("scheduled.sessions_purged", { count: removed.length });
  } catch (err) {
    log.error("scheduled.failed", describeError(err));
    throw err;
  }
}
