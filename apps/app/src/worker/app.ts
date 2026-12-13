import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { type AuthOptions, createAuth } from "./auth/index.ts";
import { dbMiddleware } from "./db.ts";
import type { AppEnv } from "./env.ts";
import { errorResponse, logRequestFailure } from "./errors.ts";
import { requestContext } from "./middleware/request-context.ts";
import { sameOriginOnly } from "./middleware/same-origin.ts";
import { accountRoutes } from "./routes/account.ts";
import { chatRoutes } from "./routes/chat.ts";
import { dayRoutes, habitRoutes, historyRoutes, progressRoutes } from "./routes/checkins.ts";
import { consentRoutes } from "./routes/consent.ts";
import { meRoutes } from "./routes/me.ts";
import { reminderRoutes, STOP_PATH } from "./routes/reminders.ts";
import { TELNYX_WEBHOOK_PATH, telnyxRoutes } from "./routes/telnyx.ts";

export type AppOptions = AuthOptions;

/**
 * The whole server side of the app. Cloudflare sends it only /api/* and /auth/*
 * (see `run_worker_first` in wrangler.jsonc); every other path is the web app's files.
 */
export function createApp(options: AppOptions = {}) {
  const auth = createAuth(options);
  const network = options.fetch ?? fetch;

  const api = new Hono<AppEnv>()
    .get("/health", (c) => c.json({ ok: true }))
    // Also proves the database answers. The deploy pipeline calls this after each release,
    // and waits for the version it just deployed to be the one that answers.
    .get("/health/db", async (c) => {
      const db = await c.var.db();
      await db.execute(sql`select 1`);
      return c.json({ ok: true, version: c.env.VERSION?.id ?? null });
    })
    .route("/me", meRoutes(auth.requireUser))
    .route("/consent", consentRoutes(auth.requireUser))
    .route(
      "/account",
      accountRoutes({
        requireUser: auth.requireUser,
        requireRecentSignIn: auth.requireRecentSignIn,
        signOut: auth.signOut,
        fetch: network,
      }),
    )
    .route("/chat", chatRoutes({ requireUser: auth.requireUser, fetch: network }))
    .route("/days", dayRoutes(auth.requireUser))
    .route("/habits", habitRoutes(auth.requireUser))
    .route("/history", historyRoutes(auth.requireUser))
    .route("/progress", progressRoutes(auth.requireUser))
    .route("/reminders", reminderRoutes({ requireUser: auth.requireUser, fetch: network }))
    .route("/telnyx", telnyxRoutes());

  const app = new Hono<AppEnv>()
    .use(requestContext)
    .use(secureHeaders())
    // Called by Auth0's servers, by mail programs acting on an unsubscribe link, and
    // by Telnyx when a phone replies to a text.
    .use(sameOriginOnly(["/auth/backchannel-logout", STOP_PATH, TELNYX_WEBHOOK_PATH]))
    .use(dbMiddleware)
    .route("/auth", auth.routes)
    .route("/api", api);

  app.notFound((c) => errorResponse(c, 404, "not_found", "Not found."));

  app.onError((err, c) => {
    // A request the framework itself could not read, such as a body that is not JSON.
    // That is the sender's mistake, not a fault of ours.
    if (err instanceof HTTPException && err.status < 500) {
      return errorResponse(c, err.status, "invalid_request", "That request could not be read.");
    }
    logRequestFailure(c, err);
    return errorResponse(c, 500, "internal_error", "Something went wrong on our side.");
  });

  return app;
}

export type AppType = ReturnType<typeof createApp>;
