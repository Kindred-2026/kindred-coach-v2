import type { EmailBinding } from "../src/worker/reminders/email.ts";

type Message = Parameters<EmailBinding["send"]>[0];

/** Headers Cloudflare Email Sending accepts besides those starting "X-". */
const ALLOWED_HEADERS = new Set(["list-unsubscribe", "list-unsubscribe-post", "list-id"]);

const refuse = (code: string, message: string) => Object.assign(new Error(message), { code });

/**
 * A stand-in for Cloudflare's `send_email` binding that keeps its rules: the shapes it
 * accepts, the headers it allows, and errors that carry a `code`. The error messages
 * name the recipient, as the real ones can, so a test can prove none of it is logged.
 */
export function createFakeEmail() {
  const sent: Message[] = [];
  const state = {
    /** Addresses on the sender's list of those that bounced or complained. */
    suppressed: new Set<string>(),
    /** Error codes to answer with, one per call, before sending normally again. */
    failures: [] as string[],
    /** Throw something that is not one of Cloudflare's errors. */
    broken: false,
    /** Every call, including those refused. */
    calls: 0,
  };

  const binding: EmailBinding = {
    async send(message) {
      state.calls += 1;
      if (state.broken) throw new TypeError(`fetch failed while sending to ${message.to}`);

      const from = message.from as { email?: unknown; name?: unknown };
      if (typeof from.email !== "string" || typeof from.name !== "string") {
        throw refuse("E_VALIDATION_ERROR", "from needs both email and name");
      }
      if (typeof message.to !== "string" || !message.to.includes("@")) {
        throw refuse("E_VALIDATION_ERROR", "to must be an address");
      }
      if (!message.subject) throw refuse("E_FIELD_MISSING", "subject is required");
      if (!message.text && !message.html) throw refuse("E_FIELD_MISSING", "text or html");
      for (const [name, value] of Object.entries(message.headers)) {
        const lower = name.toLowerCase();
        if (["from", "to", "subject", "reply-to", "cc", "bcc"].includes(lower)) {
          throw refuse("E_HEADER_USE_API_FIELD", `${name} is set by a field`);
        }
        if (!lower.startsWith("x-") && !ALLOWED_HEADERS.has(lower)) {
          throw refuse("E_HEADER_NOT_ALLOWED", `${name} is not allowed`);
        }
        if (lower === "list-unsubscribe" && !/^<https:\/\/[^<>\s]+>$/.test(value)) {
          throw refuse("E_HEADER_VALUE_INVALID", "List-Unsubscribe needs an https address");
        }
        if (lower === "list-unsubscribe-post" && value !== "List-Unsubscribe=One-Click") {
          throw refuse("E_HEADER_VALUE_INVALID", "List-Unsubscribe-Post has one valid value");
        }
      }
      if ("List-Unsubscribe-Post" in message.headers && !("List-Unsubscribe" in message.headers)) {
        throw refuse("E_HEADER_VALUE_INVALID", "List-Unsubscribe-Post needs List-Unsubscribe");
      }

      const failure = state.failures.shift();
      if (failure) throw refuse(failure, `Could not send to ${message.to}`);
      if (state.suppressed.has(message.to)) {
        throw refuse("E_RECIPIENT_SUPPRESSED", `${message.to} is suppressed`);
      }
      sent.push(message);
      return { messageId: `${sent.length}@mail.app.test` };
    },
  };

  return {
    binding,
    sent,
    state,
    reset() {
      sent.length = 0;
      state.suppressed.clear();
      state.failures.length = 0;
      state.broken = false;
      state.calls = 0;
    },
  };
}
