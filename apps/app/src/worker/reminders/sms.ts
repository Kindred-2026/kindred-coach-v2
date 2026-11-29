import { log } from "../log.ts";
import type { SendResult } from "./email.ts";

export interface OutgoingSms {
  /** The number texts come from, as "+1" and ten digits. */
  from: string;
  to: string;
  text: string;
  /**
   * Names this one message to Telnyx. A second request with the same key does not
   * send a second text: it gets the answer the first one got.
   */
  key: string;
}

export interface SmsSender {
  send(message: OutgoingSms): Promise<SendResult>;
}

const TELNYX_MESSAGES = "https://api.telnyx.com/v2/messages";

/** How long Telnyx is given to answer one request. */
const ANSWER_TIMEOUT = 20 * 1000;

type Refusal = Omit<Extract<SendResult, { ok: false }>, "ok">;

const later = (code: string, halt = false): Refusal => ({ code, again: true, gone: false, halt });
const never = (code: string, halt = false): Refusal => ({ code, again: false, gone: false, halt });
const gone = (code: string): Refusal => ({ code, again: false, gone: true });

/**
 * A request that got no clear answer: a fault at Telnyx, a broken connection, or no
 * answer in time. The text may or may not have gone. Unlike email it is safe to try
 * again, and only because every request carries a key (see `OutgoingSms.key`).
 */
const NO_CLEAR_ANSWER = later("sender_error");
export const SMS_NO_CLEAR_ANSWER: SendResult = { ok: false, ...NO_CLEAR_ANSWER };

/** What each of Telnyx's error codes means for a text. Anything else goes by the status. */
const REFUSALS: Record<string, Refusal> = {
  // The phone replied STOP. The phone company blocks every text to it until it texts START.
  "40300": gone("stopped_by_reply"),
  // Not a number a text can reach: badly formed, not in service, or a landline.
  "40310": gone("undeliverable"),
  "10016": gone("undeliverable"),
  "10002": gone("undeliverable"),
  "40001": gone("undeliverable"),
  "40012": gone("undeliverable"),
  // The number we send from, or our key, is not in order. Nothing will go until it is.
  "40329": never("sender_set_up", true),
  "40330": never("sender_set_up", true),
  "10009": never("sender_set_up", true),
  "10010": never("sender_set_up", true),
  // The account has run out of money or been paused. Texts go again once that is put right.
  "20100": later("sender_funds", true),
  "20012": later("sender_funds", true),
  "40333": later("sender_funds", true),
  "10011": later("rate_limited"),
  "40318": later("rate_limited"),
  // An earlier request with the same key is still being dealt with.
  "10036": later("still_sending"),
};

/** For an answer whose code is missing or not one we know. */
function byStatus(status: number): Refusal {
  if (status === 401) return never("sender_set_up", true);
  if (status === 429) return later("rate_limited");
  if (status >= 500) return NO_CLEAR_ANSWER;
  return never("refused");
}

/**
 * Sends through Telnyx, by plain HTTPS. `fetchImpl` is the network; tests pass a
 * stand-in for it.
 */
export function telnyxSms(
  fetchImpl: typeof fetch,
  apiKey: string,
  timeout: number = ANSWER_TIMEOUT,
): SmsSender {
  return {
    async send(message) {
      let status: number;
      let body: unknown;
      try {
        const res = await fetchImpl(TELNYX_MESSAGES, {
          method: "POST",
          headers: {
            authorization: `Bearer ${apiKey}`,
            "content-type": "application/json",
            "idempotency-key": message.key,
          },
          body: JSON.stringify({
            from: message.from,
            // One person per message.
            to: message.to,
            text: message.text,
            type: "SMS",
            // Telnyx refuses a text with a character outside the small set every phone
            // has, instead of quietly sending it as several costlier messages.
            encoding: "gsm7",
          }),
          signal: AbortSignal.timeout(timeout),
        });
        status = res.status;
        body = await res.json().catch(() => null);
      } catch {
        return SMS_NO_CLEAR_ANSWER;
      }
      if (status >= 200 && status < 300) return { ok: true };

      // The code is Telnyx's own word for what went wrong. The `detail` beside it names
      // the phone number, so it is never read.
      const raw = (body as { errors?: { code?: unknown }[] } | null)?.errors?.[0]?.code;
      const code = typeof raw === "string" && /^[0-9]{5}$/.test(raw) ? raw : null;
      const refusal =
        // With this status the code does not mean a bad number: Telnyx could not check
        // the key just now, and asks for the same request again.
        status === 503 && code === "10016"
          ? NO_CLEAR_ANSWER
          : ((code === null ? undefined : REFUSALS[code]) ?? byStatus(status));
      if (refusal.halt || refusal.code === "refused") {
        log.error("reminders.sms_refused", { senderCode: code, status });
      }
      return { ok: false, ...refusal };
    },
  };
}

/** How far a webhook's time may be from ours, in seconds, either way. */
const WEBHOOK_TOLERANCE = 5 * 60;

/** Bytes from base64, or null when the text is not base64. */
function fromBase64(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null;
  try {
    return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

/** True for a public key of the right form: 32 bytes, written in base64. */
export function isTelnyxPublicKey(text: string): boolean {
  return fromBase64(text)?.length === 32;
}

/**
 * True when a call to the webhook really came from Telnyx, and recently. Telnyx signs
 * the time it sent the call and the body, exactly as sent, with a key only it holds.
 * A call recorded and played back later fails on its time.
 */
export async function isFromTelnyx(input: {
  /** Telnyx's public key, in base64. */
  publicKey: string;
  /** The `telnyx-signature-ed25519` header. */
  signature: string | undefined;
  /** The `telnyx-timestamp` header: seconds since 1970. */
  timestamp: string | undefined;
  /** The body as it arrived, before any parsing. */
  body: string;
  now: Date;
}): Promise<boolean> {
  const { signature, timestamp } = input;
  if (signature === undefined || timestamp === undefined) return false;
  if (!/^[0-9]{1,12}$/.test(timestamp)) return false;
  if (Math.abs(input.now.getTime() / 1000 - Number(timestamp)) > WEBHOOK_TOLERANCE) return false;
  const signed = fromBase64(signature);
  const publicKey = fromBase64(input.publicKey);
  if (signed?.length !== 64 || publicKey?.length !== 32) return false;
  try {
    const key = await crypto.subtle.importKey("raw", publicKey, { name: "Ed25519" }, false, [
      "verify",
    ]);
    const bytes = new TextEncoder().encode(`${timestamp}|${input.body}`);
    return await crypto.subtle.verify("Ed25519", key, signed, bytes);
  } catch {
    return false;
  }
}

/** The words Telnyx takes as "stop texting me", unless its settings have been changed. */
export const STOP_WORDS = new Set([
  "STOP",
  "STOPALL",
  "STOP ALL",
  "UNSUBSCRIBE",
  "CANCEL",
  "END",
  "QUIT",
  "REVOKE",
  "OPT OUT",
  "OPTOUT",
  "OPT-OUT",
]);
