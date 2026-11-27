export const TELNYX_API_KEY = "KEY0TEST_telnyx-key";
/** The toll-free number the app's texts come from in tests. Not a real number. */
export const SMS_FROM = "+18335550100";
const HOST = "api.telnyx.com";

/** One text Telnyx took for sending. */
export interface SentText {
  id: string;
  from: string;
  to: string;
  text: string;
  /** The `Idempotency-Key` it came with. */
  key: string | null;
  /** How many text messages it takes to carry. One is the most a reminder may use. */
  parts: number;
}

/** An answer other than "taken": the HTTP status, and Telnyx's error code if it gives one. */
export interface Refusal {
  status: number;
  code?: string;
}

/**
 * What goes wrong with the connection for one request.
 * `down`: it fails before Telnyx sees anything. `silent`: no answer ever comes.
 * The `lost_` ones are the dangerous kind: Telnyx takes the text and sends it, and
 * only the answer goes astray, as a fault (500), a dropped connection, or silence.
 */
export type Trouble = "down" | "silent" | "lost_500" | "lost_dropped" | "lost_silent";

const BASIC =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
/** In the set too, but each takes the room of two characters. */
const DOUBLE = "^{}\\[~]|€\f";

/**
 * How many characters of a text message this takes in GSM-7, the small set of
 * characters every phone has. Null when some character is outside the set.
 */
export function gsm7Length(text: string): number | null {
  let length = 0;
  for (const char of text) {
    if (BASIC.includes(char)) length += 1;
    else if (DOUBLE.includes(char)) length += 2;
    else return null;
  }
  return length;
}

/** The HTTP status Telnyx's documentation gives for a code, where it gives one. */
const STATUS: Record<string, number> = { "10009": 401, "10010": 403, "10011": 429, "10036": 409 };

/** An answer with one of Telnyx's error codes, as a test asks for it. */
export const refusal = (code: string, status = STATUS[code] ?? 400): Refusal => ({ status, code });

const toBase64 = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)));

/**
 * A stand-in for Telnyx that keeps its rules: the key, the shape of a request to send
 * a text, the characters a text may hold, `Idempotency-Key` (a second request with a
 * key already used sends nothing and gets the first answer again), a list of phones
 * that replied STOP, and errors in Telnyx's own shape. Each error's `detail` names the
 * phone number, as the real ones do, so a test can prove none of it is logged.
 *
 * It also plays Telnyx calling the app: `sign` signs a webhook body with a real
 * Ed25519 key, whose public half the app is given as `TELNYX_PUBLIC_KEY`.
 */
export async function createFakeTelnyx() {
  const pair = (await crypto.subtle.generateKey("Ed25519", true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const publicKey = toBase64((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer);

  /** Every text taken for sending, in order. */
  const sent: SentText[] = [];
  /** The first answer given for each `Idempotency-Key`, and the request it answered. */
  const answered = new Map<string, { request: string; body: string }>();
  const state = {
    /** Answers to give, one per request, before taking texts normally again. */
    refusals: [] as Refusal[],
    /** Connection trouble, one per request. */
    trouble: [] as Trouble[],
    /** Numbers that replied STOP. A text to one is refused with code 40300. */
    optedOut: new Set<string>(),
    /** Answer the next request that carries a key as if its first try were still under way. */
    stillSending: false,
    /** Every request that reached Telnyx, including those refused. */
    calls: 0,
    /** The `Idempotency-Key` of each of those requests. */
    keys: [] as (string | null)[],
  };

  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", ...headers },
    });
  const error = (status: number, code: string, title: string, to = "") =>
    json(status, {
      errors: [{ code, title, detail: `${title}: the message to ${to} was not sent.` }],
    });

  /** Never answers. Gives up only when the caller does, as a real connection would. */
  const silence = (signal: AbortSignal | null | undefined) =>
    new Promise<Response>((_, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason));
    });

  const fetchImpl: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.host !== HOST) throw new Error(`Not a Telnyx address: ${url.host}`);
    const raw = await request.text();
    const signal = init?.signal;

    const trouble = state.trouble.shift();
    if (trouble === "down") throw new TypeError(`fetch failed: could not reach ${HOST}`);
    if (trouble === "silent") return silence(signal);

    state.calls += 1;
    const key = request.headers.get("idempotency-key");
    state.keys.push(key);

    if (request.method !== "POST" || url.pathname !== "/v2/messages") {
      return error(404, "10005", "Resource not found");
    }
    if (request.headers.get("authorization") !== `Bearer ${TELNYX_API_KEY}`) {
      return error(401, "10009", "Authentication failed");
    }
    if (key !== null && !/^[A-Za-z0-9_-]{1,255}$/.test(key)) {
      return error(400, "10015", "Invalid idempotency key");
    }
    if (!request.headers.get("content-type")?.startsWith("application/json")) {
      return error(415, "10015", "Unsupported media type");
    }
    // biome-ignore lint/suspicious/noExplicitAny: a JSON request body
    let body: any;
    try {
      body = JSON.parse(raw);
    } catch {
      return error(400, "10015", "Bad request");
    }
    const { from, to, text, type, encoding } = body ?? {};
    if (typeof to !== "string" || !/^\+[1-9][0-9]{6,14}$/.test(to)) {
      return error(400, "40310", "Invalid 'to' address", String(to));
    }
    if (from !== SMS_FROM) return error(400, "40305", "Invalid 'from' address", to);
    if (typeof text !== "string" || text === "") return error(400, "10015", "Bad request", to);
    if (type !== undefined && type !== "SMS") return error(400, "10015", "Bad request", to);
    if (encoding !== undefined && !["auto", "gsm7", "ucs2"].includes(encoding)) {
      return error(400, "10015", "Bad request", to);
    }
    const length = gsm7Length(text);
    // Asked to send in the small character set, with a character that is not in it.
    if (encoding === "gsm7" && length === null) return error(400, "10015", "Bad request", to);

    if (key !== null) {
      if (state.stillSending) {
        state.stillSending = false;
        return error(409, "10036", "A request with this key is still in progress", to);
      }
      const first = answered.get(key);
      if (first) {
        // The code Telnyx gives here is not documented; the app goes by the status.
        if (first.request !== raw) return error(422, "10015", "Key reused for another request");
        return new Response(first.body, {
          status: 200,
          headers: { "content-type": "application/json", "idempotent-replayed": "true" },
        });
      }
    }

    const refused = state.refusals.shift();
    if (refused) {
      if (refused.code === undefined) {
        return new Response("upstream error", { status: refused.status });
      }
      return error(refused.status, refused.code, "The message was refused", to);
    }
    if (state.optedOut.has(to)) {
      return json(400, {
        errors: [
          {
            code: "40300",
            title: "Blocked due to STOP message",
            detail: `Messages cannot be sent from '${from}' to '${to}' due to an existing block rule.`,
          },
        ],
      });
    }

    const long = length === null ? [...text].length > 70 : length > 160;
    const perPart = length === null ? 67 : 153;
    const message: SentText = {
      id: crypto.randomUUID(),
      from,
      to,
      text,
      key,
      parts: long ? Math.ceil((length ?? [...text].length) / perPart) : 1,
    };
    sent.push(message);
    const answer = JSON.stringify({
      data: {
        record_type: "message",
        direction: "outbound",
        id: message.id,
        type: "SMS",
        from: { phone_number: from },
        to: [{ phone_number: to, status: "queued", carrier: "Test Mobile", line_type: "Wireless" }],
        text,
        encoding: length === null ? "UCS-2" : "GSM-7",
        parts: message.parts,
        errors: [],
      },
    });
    if (key !== null) answered.set(key, { request: raw, body: answer });

    // The text has gone. What follows is only about whether the app hears so.
    if (trouble === "lost_500") return error(500, "10007", "Unexpected error", to);
    if (trouble === "lost_dropped") throw new TypeError(`fetch failed: socket closed (${to})`);
    if (trouble === "lost_silent") return silence(signal);
    return new Response(answer, { status: 200, headers: { "content-type": "application/json" } });
  };

  /** The headers Telnyx puts on a webhook: the time, and its signature over time and body. */
  async function sign(
    body: string,
    timestamp: number = Math.floor(Date.now() / 1000),
  ): Promise<Record<string, string>> {
    const bytes = new TextEncoder().encode(`${timestamp}|${body}`);
    return {
      "telnyx-signature-ed25519": toBase64(
        await crypto.subtle.sign("Ed25519", pair.privateKey, bytes),
      ),
      "telnyx-timestamp": String(timestamp),
    };
  }

  /** A webhook body in Telnyx's shape. */
  function event(type: string, payload: Record<string, unknown>): string {
    return JSON.stringify({
      data: {
        event_type: type,
        id: crypto.randomUUID(),
        occurred_at: new Date().toISOString(),
        record_type: "event",
        payload,
      },
      meta: { attempt: 1, delivered_to: "https://app.test/api/telnyx/webhook" },
    });
  }

  /**
   * The webhook for a text that reached our number. `autoresponse` is the mark Telnyx
   * adds when it took the text for STOP, START or HELP.
   */
  function received(from: string, text: string, autoresponse?: "STOP" | "START" | "HELP"): string {
    return event("message.received", {
      ...(autoresponse === undefined ? {} : { autoresponse_type: autoresponse }),
      direction: "inbound",
      id: crypto.randomUUID(),
      type: "SMS",
      text,
      encoding: "GSM-7",
      parts: 1,
      from: { phone_number: from, carrier: "Test Mobile", line_type: "Wireless" },
      to: [
        {
          phone_number: SMS_FROM,
          status: "webhook_delivered",
          carrier: "Telnyx",
          line_type: "Wireless",
        },
      ],
      media: [],
      errors: [],
    });
  }

  return {
    host: HOST,
    fetch: fetchImpl,
    publicKey,
    sent,
    state,
    sign,
    event,
    received,
    reset() {
      sent.length = 0;
      answered.clear();
      state.refusals.length = 0;
      state.trouble.length = 0;
      state.optedOut.clear();
      state.stillSending = false;
      state.calls = 0;
      state.keys.length = 0;
    },
  };
}

export type FakeTelnyx = Awaited<ReturnType<typeof createFakeTelnyx>>;
