export const ANTHROPIC_API_KEY = "test-anthropic-key";
const HOST = "api.anthropic.com";

/** One request the app made to the model provider. */
export interface ModelCall {
  model: string;
  streaming: boolean;
  // biome-ignore lint/suspicious/noExplicitAny: a JSON request body inspected by tests
  body: any;
  headers: Headers;
}

type ReplyOutcome =
  /** A normal reply. */
  | "ok"
  /** The provider is overloaded before anything is written. */
  | "overloaded"
  /** The connection fails after part of the reply has been written. */
  | "cut_off"
  /** The model declines under its safety rules. */
  | "refusal"
  /** The reply runs out of room. */
  | "max_tokens"
  /** The model thinks but writes nothing. */
  | "empty"
  /** The provider rejects the request with an error that quotes what was sent. */
  | "rejected"
  /** Part of the reply arrives damaged, as on a bad connection. */
  | "garbled";

export type ScreenOutcome =
  | "none"
  | "crisis"
  | "overloaded"
  /** Answers in ordinary words, not with the verdict asked for. */
  | "nonsense"
  /** Declines, with nothing in the answer. */
  | "refusal"
  /** Declines, and says so in words. */
  | "refusal_text"
  /** Stops part-way through the verdict. */
  | "cut_short"
  | "rejected";

/** The message the safety screen was asked to judge, taken from a request to it. */
// biome-ignore lint/suspicious/noExplicitAny: a JSON request body
export function judgedMessage(body: any): string {
  const text = String(body.messages?.[0]?.content ?? "");
  const open = "<new_message>\n";
  return text.slice(text.lastIndexOf(open) + open.length, text.lastIndexOf("\n</new_message>"));
}

/**
 * A stand-in for the Anthropic API that speaks its real wire format: JSON for the
 * safety screen, server-sent events for the coach's reply. The app is given this
 * object's `fetch` in place of the network, so the code under test is what runs in
 * production. It also refuses the request shapes the real API is documented to
 * refuse, so a wrong parameter fails here and not in front of a user.
 */
export function createFakeAnthropic() {
  const calls: ModelCall[] = [];
  const state = {
    down: false,
    screen: "none" as ScreenOutcome,
    /**
     * When set, decides the screen's answer message by message, and may take its time
     * over it. Returning nothing falls back to `screen`.
     */
    screenFor: null as
      | ((message: string) => ScreenOutcome | undefined | Promise<ScreenOutcome | undefined>)
      | null,
    reply: "ok" as ReplyOutcome,
    replyText: "That sounds like a lot to carry. What part of it is sitting heaviest today?",
    /** When set, a reply waits for this before writing anything. */
    gate: null as Promise<void> | null,
  };

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      // Tells the client library not to wait and try again, which would slow the tests.
      headers: { "content-type": "application/json", "x-should-retry": "false" },
    });
  const apiError = (status: number, type: string, message: string) =>
    json({ type: "error", error: { type, message } }, status);

  /** The rules the real API enforces that this app's requests could plausibly break. */
  // biome-ignore lint/suspicious/noExplicitAny: a JSON request body
  function rejection(body: any, headers: Headers): Response | null {
    const invalid = (message: string) => apiError(400, "invalid_request_error", message);
    if (!["claude-opus-5-5", "claude-haiku-5-5"].includes(body.model)) {
      return apiError(404, "not_found_error", `model: ${body.model}`);
    }
    if (typeof body.max_tokens !== "number") return invalid("max_tokens: field required");
    if (!Array.isArray(body.messages) || body.messages.length === 0) {
      return invalid("messages: at least one message is required");
    }
    if (body.messages[0].role !== "user") return invalid("messages: first message must be user");
    if (body.messages.at(-1).role !== "user") {
      return invalid("This model does not support assistant message prefill");
    }
    for (const key of ["temperature", "top_p", "top_k"]) {
      if (key in body) return invalid(`${key} is not supported on this model`);
    }
    if (body.thinking?.budget_tokens !== undefined)
      return invalid("budget_tokens is not supported");
    if (body.model === "claude-opus-5-5" && body.thinking?.type === "disabled") {
      return invalid("thinking cannot be disabled on this model");
    }
    if (body.inference_geo !== undefined && !["us", "global"].includes(body.inference_geo)) {
      return invalid("inference_geo: unknown value");
    }
    if (body.fallbacks !== undefined) {
      if (body.model === "claude-haiku-5-5" && body.fallbacks !== "default") {
        return invalid("fallbacks are not supported on this model");
      }
      const betas = headers.get("anthropic-beta") ?? "";
      if (!betas.includes("server-side-fallback-2026-07-01")) {
        return invalid("fallbacks requires the server-side-fallback beta header");
      }
    }
    return null;
  }

  // Real provider errors can repeat part of the request, so this one does too.
  // biome-ignore lint/suspicious/noExplicitAny: a JSON request body
  const quotingError = (body: any) =>
    apiError(
      400,
      "invalid_request_error",
      `messages: could not process ${JSON.stringify(body.messages.at(-1)?.content)}`,
    );

  // biome-ignore lint/suspicious/noExplicitAny: a JSON request body
  async function screenResponse(body: any): Promise<Response> {
    const outcome = (await state.screenFor?.(judgedMessage(body))) ?? state.screen;
    if (outcome === "overloaded") return apiError(529, "overloaded_error", "Overloaded");
    if (outcome === "rejected") return quotingError(body);
    const text =
      outcome === "nonsense"
        ? "I think this is fine"
        : outcome === "refusal_text"
          ? "I can't help with that."
          : outcome === "cut_short"
            ? '{"risk":'
            : JSON.stringify({ risk: outcome });
    const refused = outcome === "refusal" || outcome === "refusal_text";
    return json({
      id: "msg_screen",
      type: "message",
      role: "assistant",
      model: body.model,
      content: outcome === "refusal" ? [] : [{ type: "text", text }],
      stop_reason: refused ? "refusal" : outcome === "cut_short" ? "max_tokens" : "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 120, output_tokens: 6 },
    });
  }

  // biome-ignore lint/suspicious/noExplicitAny: a JSON request body
  function replyResponse(body: any): Response {
    if (state.reply === "overloaded") return apiError(529, "overloaded_error", "Overloaded");
    if (state.reply === "rejected") return quotingError(body);

    const encoder = new TextEncoder();
    const outcome = state.reply;
    const words = state.replyText.split(/(?<= )/);
    const gate = state.gate;

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const emit = (event: string, data: unknown) =>
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));

        emit("message_start", {
          type: "message_start",
          message: {
            id: "msg_reply",
            type: "message",
            role: "assistant",
            model: body.model,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: {
              input_tokens: 40,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 300,
              output_tokens: 1,
            },
          },
        });
        // The model reasons privately first; the app must not treat this as the reply.
        emit("content_block_start", {
          type: "content_block_start",
          index: 0,
          content_block: { type: "thinking", thinking: "", signature: "" },
        });
        emit("content_block_stop", { type: "content_block_stop", index: 0 });
        if (gate) await gate;

        if (outcome === "refusal") {
          emit("message_delta", {
            type: "message_delta",
            delta: { stop_reason: "refusal", stop_sequence: null },
            usage: { output_tokens: 0 },
          });
          emit("message_stop", { type: "message_stop" });
          controller.close();
          return;
        }

        if (outcome !== "empty") {
          emit("content_block_start", {
            type: "content_block_start",
            index: 1,
            content_block: { type: "text", text: "" },
          });
          const upTo = outcome === "cut_off" ? Math.ceil(words.length / 2) : words.length;
          for (const word of words.slice(0, upTo)) {
            emit("content_block_delta", {
              type: "content_block_delta",
              index: 1,
              delta: { type: "text_delta", text: word },
            });
          }
          if (outcome === "garbled") {
            controller.enqueue(
              encoder.encode(
                `event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"${state.replyText} and then it bre\n\n`,
              ),
            );
            controller.close();
            return;
          }
          if (outcome === "cut_off") {
            emit("error", {
              type: "error",
              error: { type: "overloaded_error", message: "Overloaded" },
            });
            controller.close();
            return;
          }
          emit("content_block_stop", { type: "content_block_stop", index: 1 });
        }

        emit("message_delta", {
          type: "message_delta",
          delta: {
            stop_reason: outcome === "max_tokens" ? "max_tokens" : "end_turn",
            stop_sequence: null,
          },
          usage: { output_tokens: words.length },
        });
        emit("message_stop", { type: "message_stop" });
        controller.close();
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream" } });
  }

  const fetchImpl: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (state.down) throw new TypeError("fetch failed");
    if (url.pathname !== "/v1/messages" || request.method !== "POST") {
      return apiError(404, "not_found_error", "Not found");
    }
    // The current client library sends the API key as a bearer token.
    if (request.headers.get("authorization") !== `Bearer ${ANTHROPIC_API_KEY}`) {
      return apiError(401, "authentication_error", "invalid API key");
    }
    const body = await request.json();
    // biome-ignore lint/suspicious/noExplicitAny: a JSON request body
    const { model, stream } = body as any;
    calls.push({ model, streaming: stream === true, body, headers: request.headers });

    const rejected = rejection(body, request.headers);
    if (rejected) return rejected;
    return stream === true ? replyResponse(body) : screenResponse(body);
  };

  return {
    host: HOST,
    fetch: fetchImpl,
    /** Every request the app made, oldest first. */
    calls,
    /** Requests to the safety screen. */
    screenCalls: () => calls.filter((call) => !call.streaming),
    /** Requests for a coach reply. */
    replyCalls: () => calls.filter((call) => call.streaming),
    /** Change these to make the provider misbehave. */
    state,
    reset() {
      calls.length = 0;
      state.down = false;
      state.screen = "none";
      state.screenFor = null;
      state.reply = "ok";
      state.replyText =
        "That sounds like a lot to carry. What part of it is sitting heaviest today?";
      state.gate = null;
    },
  };
}

export type FakeAnthropic = ReturnType<typeof createFakeAnthropic>;
