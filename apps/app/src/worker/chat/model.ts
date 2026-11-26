import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { log } from "../log.ts";
import { SCREEN_INSTRUCTIONS, type ScreenTurn, screenInput } from "./prompt.ts";

/** Writes the coach's replies. */
export const COACH_MODEL = "claude-opus-5-5";
/** Reads each message first and decides whether crisis resources are needed. */
export const SCREEN_MODEL = "claude-haiku-5-5";

/**
 * Where Anthropic may run the models. The privacy policy tells people their messages
 * are handled in the United States, so this must stay "us" unless that text changes
 * with it. ("global" is 10% cheaper and lets Anthropic use any country.)
 */
export const INFERENCE_GEO = "us";

// Room for the model's private reasoning as well as the reply. Reply length itself
// is set by the instructions in prompt.ts.
const REPLY_MAX_TOKENS = 8000;

// If the coach model declines a request under Anthropic's safety rules, Anthropic
// retries it once on another of its models instead of returning nothing.
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export type ModelClient = Anthropic;
export type ModelMessage = Anthropic.Beta.BetaMessageParam;

export function createModelClient(apiKey: string, fetchImpl: typeof fetch): ModelClient {
  return new Anthropic({
    apiKey,
    // The client library would otherwise write to the logs itself, and what it writes
    // can include parts of a conversation.
    logLevel: "off",
    // Wrapped so the function is never called with the client as `this`.
    fetch: (input, init) => fetchImpl(input, init),
  });
}

/** A failure described without its message, which could quote what the person wrote. */
export function describeModelError(err: unknown): { errorName: string; status: number | null } {
  if (err instanceof Anthropic.APIError) {
    return { errorName: err.name, status: err.status ?? null };
  }
  return { errorName: err instanceof Error ? err.name : "NonError", status: null };
}

const Assessment = z.object({ risk: z.enum(["none", "crisis"]) });

export type ScreenVerdict =
  | "crisis"
  | "none"
  /** No answer arrived: the model could not be reached. Asking again later may work. */
  | "unavailable"
  /**
   * An answer arrived with no verdict in it: the model refused the message, or wrote
   * something other than the verdict asked for. Asking again would get the same.
   */
  | "undecided";

/**
 * Asks the small model whether the new message suggests someone is in danger.
 * Never throws: the caller decides what a failure means.
 *
 * With `hurry`, it is asked once and given less time. That is for a message with
 * worrying words in it, where the fallback is the crisis message and the person
 * should not be left looking at nothing while the model is slow.
 */
export async function classifyRisk(
  client: ModelClient,
  recent: readonly ScreenTurn[],
  message: string,
  hurry = false,
): Promise<ScreenVerdict> {
  try {
    const response = await client.messages.create(
      {
        model: SCREEN_MODEL,
        max_tokens: 256,
        // A one-word judgement; private reasoning would only add delay before every reply.
        thinking: { type: "disabled" },
        system: SCREEN_INSTRUCTIONS,
        messages: [{ role: "user", content: screenInput(recent, message) }],
        output_config: { effort: "low", format: zodOutputFormat(Assessment) },
        inference_geo: INFERENCE_GEO,
      },
      // The person is waiting on this before the coach even starts.
      hurry ? { timeout: 5_000, maxRetries: 0 } : { timeout: 8_000, maxRetries: 1 },
    );
    // From here on an answer has arrived, so nothing below may end in "unavailable":
    // that would leave the message waiting, to get the same answer every time it is
    // asked about again. Nor is it written to the logs: the crisis message follows
    // an answer with no verdict, and nothing in the logs may say so.
    return verdictIn(response);
  } catch (err) {
    log.error("chat.screen_unavailable", describeModelError(err));
    return "unavailable";
  }
}

/** The verdict in the screening model's answer, if it gave one. */
function verdictIn(response: Anthropic.Message): "crisis" | "none" | "undecided" {
  // A refusal can still carry text, and a reply cut short can carry half an answer.
  if (response.stop_reason !== "end_turn") return "undecided";
  const text = response.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("");
  try {
    const answer = Assessment.safeParse(JSON.parse(text));
    return answer.success ? answer.data.risk : "undecided";
  } catch {
    return "undecided";
  }
}

export interface CoachReply {
  text: string;
  model: string;
  stopReason: string | null;
  inputTokens: number;
  outputTokens: number;
}

/** The model declined to answer. Not a fault: there is simply no reply to show. */
export class ReplyDeclinedError extends Error {
  constructor() {
    super("The model declined to reply");
    this.name = "ReplyDeclinedError";
  }
}

/**
 * Asks the coach model for a reply, handing each piece of text to `onText` as it
 * is written. Throws if the model cannot be reached, declines, or says nothing.
 */
export async function streamCoachReply(
  client: ModelClient,
  input: { system: string; messages: ModelMessage[] },
  onText: (text: string) => Promise<void>,
): Promise<CoachReply> {
  const stream = client.beta.messages.stream({
    model: COACH_MODEL,
    max_tokens: REPLY_MAX_TOKENS,
    system: input.system,
    messages: input.messages,
    output_config: { effort: "low" },
    inference_geo: INFERENCE_GEO,
    // Lets Anthropic reuse its reading of the earlier turns when the next message
    // arrives within a few minutes, which is cheaper and faster.
    cache_control: { type: "ephemeral" },
    betas: [FALLBACK_BETA],
    fallbacks: "default",
  });

  for await (const event of stream) {
    if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
      await onText(event.delta.text);
    }
  }
  const message = await stream.finalMessage();

  if (message.stop_reason === "refusal") throw new ReplyDeclinedError();
  const text = message.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("")
    .trim();
  if (text === "") throw new Error("The model returned no text");

  return {
    text,
    model: message.model,
    stopReason: message.stop_reason,
    inputTokens:
      message.usage.input_tokens +
      (message.usage.cache_creation_input_tokens ?? 0) +
      (message.usage.cache_read_input_tokens ?? 0),
    outputTokens: message.usage.output_tokens,
  };
}
