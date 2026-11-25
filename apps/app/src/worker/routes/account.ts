import { Hono, type MiddlewareHandler } from "hono";
import { deleteAccountData, finishDeletion } from "../account/deletion.ts";
import { buildExport } from "../account/user-data.ts";
import type { AppContext, AppEnv } from "../env.ts";
import { log } from "../log.ts";

interface AccountDeps {
  requireUser: MiddlewareHandler<AppEnv>;
  /** Ends the browser's session and returns where to send it next. */
  signOut: (c: AppContext) => Promise<string>;
  fetch: typeof fetch;
}

/**
 * A person's control over their own data. Open to anyone signed in, including
 * people who have not agreed to the terms or live where the service is not offered:
 * they must still be able to see and remove what is held about them.
 */
export function accountRoutes({ requireUser, signOut, fetch: fetchImpl }: AccountDeps) {
  return new Hono<AppEnv>()
    .use(requireUser)
    .get("/export", async (c) => {
      const data = await buildExport(await c.var.db(), c.var.user);
      log.info("account.exported", { requestId: c.var.requestId, userId: c.var.user.id });
      return c.body(JSON.stringify(data, null, 2), 200, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": 'attachment; filename="kindred-coach-my-data.json"',
      });
    })
    .delete("/", async (c) => {
      const db = await c.var.db();
      const deletion = await deleteAccountData(db, c.var.user);
      const finished = await finishDeletion(db, c.env, fetchImpl, deletion);
      log.info("account.deleted", {
        requestId: c.var.requestId,
        deletionId: deletion.id,
        auth0: finished ? "removed" : "queued",
      });
      return c.json({ redirectTo: await signOut(c) });
    });
}
