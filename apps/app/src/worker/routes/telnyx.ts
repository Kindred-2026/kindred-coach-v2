import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { E164_NORTH_AMERICA } from "../../shared/phone.ts";
import type { AppEnv } from "../env.ts";
import { errorResponse } from "../errors.ts";
import { log } from "../log.ts";
import { stopTextsTo } from "../reminders/phone.ts";
import { isFromTelnyx, STOP_WORDS } from "../reminders/sms.ts";
import { smsSetUp } from "../reminders/store.ts";

/** The address Telnyx calls when something happens to a text, such as a reply to one. */
export const TELNYX_WEBHOOK_PATH = "/api/telnyx/webhook";

const webhookBody = bodyLimit({
  maxSize: 64 * 1024,
  onError: (c) => errorResponse(c, 413, "too_large", "That is too much to take at once."),
});

/** The parts of a Telnyx event the app reads. Everything else in it is left alone. */
interface TelnyxEvent {
  data?: {
    event_type?: unknown;
    payload?: {
      /** "STOP", "START" or "HELP" when Telnyx took the text for one of those words. */
      autoresponse_type?: unknown;
      text?: unknown;
      from?: { phone_number?: unknown };
    };
  };
}

export function telnyxRoutes() {
  return new Hono<AppEnv>().post("/webhook", webhookBody, async (c) => {
    const setUp = smsSetUp(c.env);
    if (!setUp) return errorResponse(c, 404, "not_found", "Not found.");

    // The body exactly as it arrived: that, and not a tidied copy, is what was signed.
    // Nothing in it is believed, or even parsed, until the signature has been checked.
    const body = await c.req.text();
    const genuine = await isFromTelnyx({
      publicKey: setUp.publicKey,
      signature: c.req.header("telnyx-signature-ed25519"),
      timestamp: c.req.header("telnyx-timestamp"),
      body,
      now: new Date(),
    });
    if (!genuine) return errorResponse(c, 401, "bad_signature", "That signature is not valid.");

    let event: TelnyxEvent | null = null;
    try {
      event = JSON.parse(body) as TelnyxEvent | null;
    } catch {
      // Signed, but not something we can read. It is acknowledged like any other.
    }
    const type = event?.data?.event_type;
    let stopped = 0;
    if (type === "message.received") {
      const payload = event?.data?.payload;
      const word = typeof payload?.text === "string" ? payload.text.trim().toUpperCase() : "";
      const from = payload?.from?.phone_number;
      // Telnyx marks a text it took as STOP. The words are checked as well, in case
      // the mark is ever missing. START changes nothing here: the person switches
      // texts back on themselves, which is where they agree again.
      const stop = payload?.autoresponse_type === "STOP" || STOP_WORDS.has(word);
      if (stop && typeof from === "string" && E164_NORTH_AMERICA.test(from)) {
        stopped = await stopTextsTo(await c.var.db(), from, new Date());
      }
    }
    // The kind of event and a count. Never the number or the words of the text.
    log.info("telnyx.webhook", {
      requestId: c.var.requestId,
      eventType: typeof type === "string" && /^[a-z_.]{1,60}$/.test(type) ? type : "other",
      stopped,
    });
    // Always, once the signature is good: Telnyx sends again anything not acknowledged.
    return c.json({ ok: true });
  });
}
