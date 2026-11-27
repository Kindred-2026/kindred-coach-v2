import { zValidator } from "@hono/zod-validator";
import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { toE164 } from "../../shared/phone.ts";
import {
  type EmailReadiness,
  phoneCodeText,
  type ReminderSettings,
  type SmsReadiness,
  STOP_TOKEN,
} from "../../shared/reminders.ts";
import { isClockTime, isTimeZone } from "../../shared/zone-time.ts";
import type { AppContext, AppEnv } from "../env.ts";
import { errorResponse } from "../errors.ts";
import { log } from "../log.ts";
import { requireOnboarded } from "../middleware/require-onboarded.ts";
import { confirmPhone, readPhone, removePhone, startPhoneCheck } from "../reminders/phone.ts";
import { telnyxSms } from "../reminders/sms.ts";
import {
  emailReadiness,
  readSettings,
  saveSettings,
  smsReadiness,
  smsSetUp,
  stopEmailByLink,
} from "../reminders/store.ts";

/** The address a mail program's own "unsubscribe" button calls, with no sign-in. */
export const STOP_PATH = "/api/reminders/stop";

/** How long Telnyx is given to take the text that carries a code. Someone is waiting. */
const CODE_TEXT_TIMEOUT = 10 * 1000;

const smallBody = bodyLimit({
  maxSize: 8 * 1024,
  onError: (c) => errorResponse(c, 413, "too_large", "That is too much to save at once."),
});

const time = z.object({ on: z.boolean(), at: z.string().refine(isClockTime) });
const route = z.object({ on: z.boolean(), agreedTo: z.string().max(40).optional() });

const settingsToSave = z.object({
  // The zone the times are in: the device's at first, afterwards the one the person
  // chose to keep or move to.
  timeZone: z.string().max(64).refine(isTimeZone),
  morning: time,
  evening: time,
  email: route,
  // A page loaded before text messages existed sends nothing here, and its saves must
  // go on working: text messages are then left as they are.
  // `number` is the mobile number the wording named when the person agreed, exactly as
  // this server gave it. It is looked at only when texts are being switched on.
  sms: route.extend({ number: z.string().max(40).optional() }).optional(),
});

const stopLink = z.object({ t: z.string().regex(STOP_TOKEN) });

const phoneToCheck = z.object({ number: z.string().max(40) });
const codeToCheck = z.object({ code: z.string().max(40) });

const WHY_NOT: Record<Exclude<EmailReadiness["state"], "ready">, string> = {
  no_address: "Your account has no email address, so reminders cannot be emailed to you.",
  unconfirmed:
    "Your email address has not been confirmed yet. Confirm it, sign out and in again, then switch email reminders on.",
  not_set_up: "Email reminders are not available yet.",
};

const WHY_NO_TEXTS: Record<Exclude<SmsReadiness["state"], "ready">, string> = {
  no_phone: "Add your mobile number and confirm it, then switch text message reminders on.",
  unconfirmed:
    "Your phone number has not been confirmed yet. Enter the code we texted to it, then switch text message reminders on.",
  not_set_up: "Text message reminders are not available yet.",
};

export interface ReminderDeps {
  requireUser: MiddlewareHandler<AppEnv>;
  /** The network. Tests replace it; production passes the real `fetch`. */
  fetch: typeof fetch;
}

/** Everything the Reminders page shows, as it stands now. */
async function everything(c: AppContext): Promise<{
  settings: ReminderSettings;
  email: EmailReadiness;
  sms: SmsReadiness;
}> {
  const db = await c.var.db();
  return {
    settings: await readSettings(db, c.var.user.id),
    email: emailReadiness(c.var.user, c.env),
    sms: smsReadiness(await readPhone(db, c.var.user.id), c.env),
  };
}

export function reminderRoutes({ requireUser, fetch: network }: ReminderDeps) {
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

      .get("/", async (c) => c.json(await everything(c)))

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
          const saved = await saveSettings(
            db,
            c.var.user,
            c.req.valid("json"),
            email,
            smsSetUp(c.env) !== null,
            new Date(),
          );
          if (saved === "email_unavailable") {
            return errorResponse(
              c,
              409,
              "email_unavailable",
              email.state === "ready" ? WHY_NOT.not_set_up : WHY_NOT[email.state],
            );
          }
          const sms = smsReadiness(await readPhone(db, c.var.user.id), c.env);
          if (saved === "sms_unavailable") {
            return errorResponse(
              c,
              409,
              "sms_unavailable",
              sms.state === "ready" ? WHY_NO_TEXTS.not_set_up : WHY_NO_TEXTS[sms.state],
            );
          }
          // Each route has a code of its own, so that the page knows which wording is
          // meant without reading the words.
          if (saved === "agreement_needed") {
            return errorResponse(
              c,
              409,
              "agreement_needed",
              "Read how email reminders work and agree before switching them on.",
            );
          }
          if (saved === "sms_agreement_needed") {
            return errorResponse(
              c,
              409,
              "sms_agreement_needed",
              "Read how text message reminders work and agree before switching them on.",
            );
          }
          if (saved === "sms_number_changed") {
            return errorResponse(
              c,
              409,
              "sms_number_changed",
              "Your mobile number has changed. Read how text message reminders work again and agree.",
            );
          }
          return c.json({ settings: saved, email, sms });
        },
      )

      /*
       * The person's phone number for text messages. Giving a number texts a code to
       * it, and the number counts for nothing until that code comes back: a number
       * typed wrongly, or on purpose, is somebody else's phone.
       */

      .put(
        "/phone",
        zValidator("json", phoneToCheck, (result, c) => {
          if (!result.success) {
            return errorResponse(c, 400, "invalid_number", "Enter a mobile phone number.");
          }
        }),
        async (c) => {
          const number = toE164(c.req.valid("json").number);
          if (number === null) {
            return errorResponse(
              c,
              400,
              "invalid_number",
              "Enter a Canadian or US mobile number, with its area code.",
            );
          }
          const setUp = smsSetUp(c.env);
          if (!setUp) return errorResponse(c, 409, "sms_unavailable", WHY_NO_TEXTS.not_set_up);

          const db = await c.var.db();
          const started = await startPhoneCheck(
            db,
            c.var.user.id,
            number,
            c.env.SESSION_SECRET,
            new Date(),
          );
          if (started === "too_many_codes") {
            return errorResponse(
              c,
              429,
              "too_many_codes",
              "Too many codes have been sent. Wait a while before asking for another.",
            );
          }
          const sent = await telnyxSms(network, setUp.apiKey, CODE_TEXT_TIMEOUT).send({
            from: setUp.from,
            to: number,
            text: phoneCodeText(started.code),
            // Sent once and never again, so any value nobody else has used will do.
            key: crypto.randomUUID(),
          });
          if (!sent.ok) {
            log.warn("reminders.phone_code_failed", {
              requestId: c.var.requestId,
              reason: sent.code,
            });
            // A fault on our side or Telnyx's: the number may be perfectly good, and
            // the words say so. Not "try again" at once, because each try is counted.
            if (!sent.gone) {
              return errorResponse(
                c,
                502,
                "sms_failed",
                // A refusal the app does not know the meaning of may be about the number
                // or about us, so those words vouch for neither.
                sent.code === "refused"
                  ? "We could not send the text. Check the number, or try again later."
                  : "We could not send the text just now. The problem is on our side, not with your number. Please try again later.",
              );
            }
            // What is left is a refusal because of the phone itself: it has replied
            // STOP to our texts, or it cannot be texted. Whoever is asking has not
            // shown that the phone is theirs, so they must not learn that about it.
            // The answer below is therefore the one a text that went gets, in every
            // part. The code step on the page always says what to do when no text
            // arrives, which is what someone in either case needs to be told.
          }
          return c.json(await everything(c));
        },
      )

      .post(
        "/phone/confirm",
        zValidator("json", codeToCheck, (result, c) => {
          if (!result.success) {
            return errorResponse(c, 400, "invalid_request", "Enter the code from the text.");
          }
        }),
        async (c) => {
          // People type a code as they read it, sometimes with a space in the middle.
          const code = c.req.valid("json").code.replace(/\s/g, "");
          if (!/^[0-9]{6}$/.test(code)) {
            return errorResponse(c, 400, "invalid_request", "Enter the 6 digits from the text.");
          }
          const db = await c.var.db();
          const outcome = await confirmPhone(
            db,
            c.var.user.id,
            code,
            c.env.SESSION_SECRET,
            new Date(),
          );
          if (outcome === "wrong_code") {
            return errorResponse(
              c,
              400,
              "wrong_code",
              "That is not the code. Check the text and try again.",
            );
          }
          if (outcome === "too_many_tries") {
            return errorResponse(
              c,
              409,
              "code_expired",
              "That code has been tried too many times. Ask for a new one.",
            );
          }
          if (outcome === "code_expired") {
            return errorResponse(
              c,
              409,
              "code_expired",
              "That code no longer works. Ask for a new one.",
            );
          }
          return c.json(await everything(c));
        },
      )

      .delete("/phone", async (c) => {
        const db = await c.var.db();
        await removePhone(db, c.var.user.id, new Date());
        return c.json(await everything(c));
      })
  );
}
