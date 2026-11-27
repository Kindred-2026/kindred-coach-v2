import { accountDeletions, type Db, type User, users } from "@kindred/db";
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { Auth0ManagementError, deleteAuth0User } from "../auth/management.ts";
import type { Bindings } from "../env.ts";
import { log } from "../log.ts";

/** How many unfinished deletions one scheduled run works through. */
const RETRY_BATCH = 10;

interface PendingDeletion {
  id: string;
  auth0Sub: string;
}

/**
 * Removes everything this database holds about a person, in one step, and leaves a
 * note of the follow-up work still owed elsewhere. Every table that references the
 * user is deleted with it (the database enforces that; see `USER_DATA_TABLES`), with
 * one exception: the record of codes texted to a phone loses the account and is kept
 * for the rest of its day, so that deleting an account does not start the limit on
 * codes to one number afresh (see `phoneCodesSent` in the schema).
 */
export async function deleteAccountData(db: Db, user: User): Promise<PendingDeletion> {
  return db.transaction(async (tx) => {
    const [deletion] = await tx
      .insert(accountDeletions)
      .values({ userId: user.id, auth0Sub: user.auth0Sub })
      .returning({ id: accountDeletions.id });
    if (!deletion) throw new Error("Deletion record was not created");
    await tx.delete(users).where(eq(users.id, user.id));
    return { id: deletion.id, auth0Sub: user.auth0Sub };
  });
}

/**
 * Removes the person's login at Auth0 and marks the deletion finished. If Auth0 cannot
 * be reached the deletion stays open and the hourly job tries again; it is never
 * quietly dropped. Returns whether it finished.
 */
export async function finishDeletion(
  db: Db,
  env: Bindings,
  fetchImpl: typeof fetch,
  deletion: PendingDeletion,
): Promise<boolean> {
  try {
    await deleteAuth0User(env, deletion.auth0Sub, fetchImpl);
  } catch (err) {
    const code = err instanceof Auth0ManagementError ? err.code : "auth0_unreachable";
    const [row] = await db
      .update(accountDeletions)
      .set({ attempts: sql`${accountDeletions.attempts} + 1`, lastError: code })
      .where(eq(accountDeletions.id, deletion.id))
      .returning({ attempts: accountDeletions.attempts });
    log.error("account.deletion_unfinished", {
      deletionId: deletion.id,
      code,
      attempts: row?.attempts,
    });
    return false;
  }
  await db
    .update(accountDeletions)
    .set({
      attempts: sql`${accountDeletions.attempts} + 1`,
      completedAt: sql`now()`,
      // No longer needed, so no longer kept.
      auth0Sub: null,
      lastError: null,
    })
    .where(eq(accountDeletions.id, deletion.id));
  return true;
}

/** Run by the hourly job: picks up deletions that could not be finished earlier. */
export async function retryUnfinishedDeletions(
  db: Db,
  env: Bindings,
  fetchImpl: typeof fetch,
): Promise<{ finished: number; unfinished: number }> {
  const rows = await db
    .select({ id: accountDeletions.id, auth0Sub: accountDeletions.auth0Sub })
    .from(accountDeletions)
    .where(and(isNull(accountDeletions.completedAt), isNotNull(accountDeletions.auth0Sub)))
    .orderBy(asc(accountDeletions.requestedAt))
    .limit(RETRY_BATCH);

  let finished = 0;
  for (const row of rows) {
    if (row.auth0Sub === null) continue;
    if (await finishDeletion(db, env, fetchImpl, { id: row.id, auth0Sub: row.auth0Sub })) {
      finished++;
    }
  }
  return { finished, unfinished: rows.length - finished };
}
