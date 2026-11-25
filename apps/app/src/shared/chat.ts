/** Limits and shapes the chat screen and the server both rely on. */

/** The longest single message a person can send. */
export const MAX_MESSAGE_CHARS = 4000;

/** Coach replies one person can ask for per day (UTC). Crisis support never counts. */
export const DAILY_REPLY_LIMIT = 50;

/** After this many messages a conversation is closed and a new one must be started. */
export const MAX_CONVERSATION_MESSAGES = 400;

/**
 * Who a message is from: the person, the AI model, or the app itself. A
 * "crisis_support" message is the fixed text in `crisis.ts`; the model never writes it.
 */
export const MESSAGE_ROLES = ["user", "assistant", "crisis_support"] as const;
export type MessageRole = (typeof MESSAGE_ROLES)[number];

export interface ChatMessage {
  id: string;
  role: MessageRole;
  content: string;
  createdAt: string;
  /** True when the reply ran out of room and stops mid-thought. */
  truncated: boolean;
}

/**
 * What the server sends while answering a message, in order: `accepted` once the
 * person's message is stored, `delta` for each piece of the reply as it is written,
 * then exactly one of `reply` (the stored reply) or `error`.
 */
export type ChatEvent =
  | { event: "accepted"; data: { conversationId: string; message: ChatMessage } }
  | { event: "delta"; data: { text: string } }
  | { event: "reply"; data: { message: ChatMessage } }
  | { event: "error"; data: { code: string; message: string } };
