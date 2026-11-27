import { zValidator } from "@hono/zod-validator";
import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { type EmailReadiness, type ReminderSettings, STOP_TOKEN } from "../../shared/reminders.ts";
import { isClockTime, isTimeZone } from "../../shared/zone-time.ts";
import type { AppEnv } from "../env.ts";
import { errorResponse } from "../errors.ts";
import { log } from "../log.ts";
import { requireOnboarded } from "../middleware/require-onboarded.ts";
import { emailReadiness, readSettings, saveSettings, stopEmailByLink } from "../reminders/store.ts";

/** The address a mail program's own "unsubscribe" button calls, with no sign-in. */
export const STOP_PATH = "/api/reminders/stop";

const smallBody = bodyLimit({
  maxSize: 8 * 1024,
  onError: (c) => errorResponse(c, 413, "too_large", "That is too much to save at once."),
});

const time = z.object({ on: z.boolean(), at: z.string().refine(isClockTime) });

const settingsToSave = z.object({
  // The zone the times are in: the device's at first, afterwards the one the person
  // chose to keep or move to.
  timeZone: z.string().max(64).refine(isTimeZone),
  morning: time,
  evening: time,
  email: z.object({ on: z.boolean(), agreedTo: z.string().max(40).optional() }),
});

const stopLink = z.object({ t: z.string().regex(STOP_TOKEN) });

const WHY_NOT: Record<Exclude<EmailReadiness["state"], "ready">, string> = {
  no_address: "Your account has no email address, so reminders cannot be emailed to you.",
  unconfirmed:
    "Your email address has not been confirmed yet. Confirm it, sign out and in again, then switch email reminders on.",
  not_set_up: "Email reminders are not available yet.",
};

export function reminderRoutes(requireUser: MiddlewareHandler<AppEnv>) {
  const noSuchLink = zValidator("query", stopLink, (result, c) => {
    if (!result.success) return errorResponse(c, 404, "not_found", "That link is not one of ours.");
  });

  return (
    new Hono<AppEnv>()
      /*
       * The two addresses reached from an email, by someone who may not be signed in.
       * Declared before the sign-in check below, so it does not apply to them. All
       * the link can do is switch email reminders off for the person it was sent to.
       */

      // A mail program that opens the unsubscribe address in a browser instead of
      // calling it. Nothing changes on a plain visit, because link checkers visit
      // every link in a message: the page asks first.
      // A link mangled on the way gets the same page, which says so in plain words.
      .get("/stop", (c) => {
        const t = c.req.query("t") ?? "";
        return c.redirect(STOP_TOKEN.test(t) ? `/stop-reminders?t=${t}` : "/stop-reminders", 303);
      })
      .post("/stop", noSuchLink, async (c) => {
        const db = await c.var.db();
        const stopped = await stopEmailByLink(db, c.req.valid("query").t, new Date());
        if (!stopped) return errorResponse(c, 404, "not_found", "That link is not one of ours.");
        log.info("reminders.stopped_by_link", { requestId: c.var.requestId });
        return c.json({ stopped: true });
      })

      .use(requireUser, requireOnboarded, smallBody)

      .get("/", async (c) => {
        const db = await c.var.db();
        const settings: ReminderSettings = await readSettings(db, c.var.user.id);
        return c.json({ settings, email: emailReadiness(c.var.user, c.env) });
      })

      .put(
        "/",
        zValidator("json", settingsToSave, (result, c) => {
          if (!result.success) {
            return errorResponse(c, 400, "invalid_request", "Check the times and try again.");
          }
        }),
        async (c) => {
          const db = await c.var.db();
          const email = emailReadiness(c.var.user, c.env);
          const saved = await saveSettings(db, c.var.user, c.req.valid("json"), email, new Date());
          if (saved === "email_unavailable") {
            return errorResponse(
              c,
              409,
              "email_unavailable",
              email.state === "ready" ? WHY_NOT.not_set_up : WHY_NOT[email.state],
            );
          }
          if (saved === "agreement_needed") {
            return errorResponse(
              c,
              409,
              "agreement_needed",
              "Read how email reminders work and agree before switching them on.",
            );
          }
          return c.json({ settings: saved, email });
        },
      )
  );
}
