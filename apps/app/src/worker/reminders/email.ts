import { SENDER_NAME } from "../../shared/reminders.ts";
import { log } from "../log.ts";

export interface OutgoingEmail {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
  /** Where a mail program's own "unsubscribe" button sends its one request. */
  stopUrl: string;
}

/**
 * What became of one attempt to send.
 *
 * `again`: the sender did not take the message and may take it later.
 * `gone`: this address cannot be delivered to; do not write to it again.
 * `halt`: the sender is refusing everything (a daily limit, a fault in the set-up),
 * so the rest of this run would fail the same way.
 */
export type SendResult =
  | { ok: true }
  | { ok: false; code: string; again: boolean; gone: boolean; halt?: boolean };

export interface EmailSender {
  send(message: OutgoingEmail): Promise<SendResult>;
}

/**
 * The part of Cloudflare's `send_email` binding the app uses (Email Sending, declared
 * in wrangler.jsonc). It answers with a message id, or throws an error carrying a
 * `code` such as `E_RATE_LIMIT_EXCEEDED`.
 */
export interface EmailBinding {
  send(message: {
    from: { email: string; name: string };
    to: string;
    subject: string;
    text: string;
    html: string;
    headers: Record<string, string>;
  }): Promise<{ messageId: string }>;
}

type Refusal = Omit<Extract<SendResult, { ok: false }>, "ok">;

const later = (code: string, halt = false): Refusal => ({ code, again: true, gone: false, halt });
const never = (code: string, halt = false): Refusal => ({ code, again: false, gone: false, halt });

/** What each of Cloudflare's error codes means for a reminder. Anything else is `refused`. */
const REFUSALS: Record<string, Refusal> = {
  E_RATE_LIMIT_EXCEEDED: later("rate_limited"),
  // A fault on the sender's side. It does not say whether the message went before
  // the fault, so it is treated as "may have gone" and not tried again.
  E_INTERNAL_SERVER_ERROR: never("sender_error"),
  // The whole account, not this message: nothing more will go until it clears.
  E_DAILY_LIMIT_EXCEEDED: later("daily_limit", true),
  E_EMAIL_SENDING_NOT_READY: later("sender_not_ready", true),
  // A suppressed address: either this recipient (one that bounced or complained) or
  // the sender's own address. Cloudflare gives the same code for both, and the message
  // that might tell them apart can name the address, so it is never read. Since it may
  // be the sender, the person's email is not switched off; the run decides whether it
  // is the sender (see `SUPPRESSED_IN_A_ROW` in run.ts). Nothing was sent, but a
  // suppressed address stays so, so it is not tried again.
  E_RECIPIENT_SUPPRESSED: never("suppressed"),
  // The receiving mail server said no. If the address is truly dead the sender adds it
  // to its list, and the next reminder gets the answer above.
  E_DELIVERY_FAILED: never("delivery_failed"),
  E_RECIPIENT_NOT_ALLOWED: never("recipient_not_allowed"),
  E_RECIPIENT_PLAN_RESTRICTED: never("recipient_not_allowed", true),
  E_ACCOUNT_SUSPENDED: never("sender_set_up", true),
  E_SENDER_NOT_VERIFIED: never("sender_set_up", true),
  E_SENDER_DOMAIN_NOT_AVAILABLE: never("sender_set_up", true),
  E_SENDER_DOMAIN_NOT_CONFIGURED: never("sender_set_up", true),
};

/** Sends through Cloudflare Email Sending. */
export function cloudflareEmail(binding: EmailBinding): EmailSender {
  return {
    async send(message) {
      try {
        await binding.send({
          from: { email: message.from, name: SENDER_NAME },
          // One person per message: nobody's address is shown to anyone else, and one
          // bad address cannot fail another person's reminder.
          to: message.to,
          subject: message.subject,
          text: message.text,
          html: message.html,
          headers: {
            "List-Unsubscribe": `<${message.stopUrl}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
        });
        return { ok: true };
      } catch (err) {
        // The code is Cloudflare's own word for what went wrong. The message beside it
        // can name the address, so it is never read.
        const raw = (err as { code?: unknown } | null)?.code;
        const code = typeof raw === "string" && /^E_[A-Z_]{1,60}$/.test(raw) ? raw : null;
        const refusal = (code && REFUSALS[code]) || never(code ? "refused" : "unknown");
        if (refusal.halt || refusal.code === "refused" || refusal.code === "suppressed") {
          log.error("reminders.email_refused", { senderCode: code });
        }
        return { ok: false, ...refusal };
      }
    },
  };
}
