import { hc, type InferResponseType } from "hono/client";
import type { ChatEvent, ChatMessage } from "../shared/chat.ts";
import { CONSENT_VERSION } from "../shared/legal.ts";
import type { AppType } from "../worker/app.ts";

/**
 * The typed API client. Route paths, request bodies and response shapes come from
 * the server code itself, so the two cannot drift apart.
 */
export const api = hc<AppType>("/", {
  init: { credentials: "same-origin" },
});

export type Profile = InferResponseType<typeof api.api.me.$get, 200>["user"];

/** A request the server answered with an error, or that never got an answer. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export async function toApiError(res: Response): Promise<ApiError> {
  const body = (await res.json().catch(() => null)) as {
    error?: { code?: string; message?: string };
  } | null;
  return new ApiError(
    res.status,
    body?.error?.code ?? "unknown",
    body?.error?.message ?? "Something went wrong.",
  );
}

/** The signed-in user, or null when nobody is signed in. Throws on any other failure. */
export async function fetchMe(): Promise<Profile | null> {
  const res = await api.api.me.$get();
  if (res.status === 401) return null;
  if (res.status !== 200) throw await toApiError(res);
  return (await res.json()).user;
}

export async function updateMe(changes: {
  displayName?: string;
  timezone?: string;
}): Promise<Profile> {
  const res = await api.api.me.$patch({ json: changes });
  if (res.status !== 200) throw await toApiError(res);
  return (await res.json()).user;
}

/**
 * Records that the person confirmed their age and agreed to the terms shown on the
 * welcome screen. Call it only after they have ticked every box there.
 */
export async function giveConsent(region: string): Promise<Profile> {
  const res = await api.api.consent.$post({
    json: { region, version: CONSENT_VERSION, adult: true, terms: true, healthInformation: true },
  });
  if (res.status !== 200) throw await toApiError(res);
  return (await res.json()).user;
}

export async function withdrawConsent(): Promise<Profile> {
  const res = await api.api.consent.$delete();
  if (res.status !== 200) throw await toApiError(res);
  return (await res.json()).user;
}

/** A link to this downloads everything held about the signed-in person. */
export const EXPORT_URL = "/api/account/export";

/** Deletes the account and everything in it, then leaves the page. */
export async function deleteAccount(): Promise<void> {
  const res = await api.api.account.$delete();
  if (res.status !== 200) throw await toApiError(res);
  window.location.assign((await res.json()).redirectTo);
}

/** Ends the session here and at Auth0, then leaves the page. */
export async function signOut(): Promise<void> {
  const res = await api.auth.logout.$post();
  if (res.status !== 200) throw await toApiError(res);
  window.location.assign((await res.json()).redirectTo);
}

export function signInUrl(): string {
  // Drop the "sign-in failed" marker so it is not carried into the page after a retry.
  const query = new URLSearchParams(window.location.search);
  query.delete("signin");
  const here = window.location.pathname + (query.size > 0 ? `?${query}` : "");
  return `/auth/login?return_to=${encodeURIComponent(here)}`;
}

export type ConversationSummary = InferResponseType<
  typeof api.api.chat.conversations.$get,
  200
>["conversations"][number];

export async function listConversations(): Promise<ConversationSummary[]> {
  const res = await api.api.chat.conversations.$get();
  if (res.status !== 200) throw await toApiError(res);
  return (await res.json()).conversations;
}

export async function fetchConversation(id: string): Promise<ChatMessage[]> {
  const res = await api.api.chat.conversations[":id"].$get({ param: { id } });
  if (res.status !== 200) throw await toApiError(res);
  return (await res.json()).messages;
}

export async function deleteConversation(id: string): Promise<void> {
  const res = await api.api.chat.conversations[":id"].$delete({ param: { id } });
  if (res.status !== 200) throw await toApiError(res);
}

/**
 * Reads a chat answer as it arrives. The server sends a stream of events, not one
 * JSON body, so that the reply can appear while it is still being written.
 */
async function* chatEvents(path: string, body?: unknown): AsyncGenerator<ChatEvent> {
  const res = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (res.status !== 200 || !res.body) throw await toApiError(res);

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffered = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffered += value;
    // Events are separated by a blank line; the last piece may still be incomplete.
    const blocks = buffered.split("\n\n");
    buffered = blocks.pop() ?? "";
    for (const block of blocks) {
      const event = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (event && data !== undefined) yield { event, data: JSON.parse(data) } as ChatEvent;
    }
  }
}

/** Sends a message to the coach. Leave `conversationId` out to start a new conversation. */
export function sendChatMessage(content: string, conversationId: string | null) {
  return chatEvents("/api/chat/messages", {
    content,
    ...(conversationId === null ? {} : { conversationId }),
  });
}

/** Asks again for a reply to the last message, when it never got one. */
export function retryChatReply(conversationId: string) {
  return chatEvents(`/api/chat/conversations/${encodeURIComponent(conversationId)}/reply`);
}
