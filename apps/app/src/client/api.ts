import { hc, type InferResponseType } from "hono/client";
import { type ChatEvent, type ChatMessage, parseChatEvents } from "../shared/chat.ts";
import type {
  DayRecord,
  EveningReflection,
  Habit,
  MorningCheckIn,
  PastDay,
  Progress,
  ProgressRange,
} from "../shared/checkins.ts";
import { CONSENT_VERSION } from "../shared/legal.ts";
import type {
  EmailReadiness,
  ReminderSettings,
  ReminderTime,
  SmsReadiness,
} from "../shared/reminders.ts";
import type { SignInSettings } from "../shared/sign-in.ts";
import type { AppType } from "../worker/app.ts";
import { forgetEverythingKept } from "./kept-draft.ts";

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
  forgetEverythingKept();
  window.location.assign((await res.json()).redirectTo);
}

/** How the signed-in person signs in, as Auth0 has it. */
export async function fetchSignInSettings(): Promise<SignInSettings> {
  const res = await api.api.account["sign-in"].$get();
  if (res.status !== 200) throw await toApiError(res);
  return (await res.json()).signIn;
}

/**
 * Where to send someone who must sign in again before changing how they sign in.
 * `fresh=1` has Auth0 check them even if it still remembers them; they come back to
 * the Account page.
 */
export const SIGN_IN_AGAIN_URL = `/auth/login?fresh=1&return_to=${encodeURIComponent("/account")}`;

/** True when the server wants a sign-in from the last few minutes first. */
export function needsSignInAgain(err: unknown): boolean {
  return err instanceof ApiError && err.code === "sign_in_again";
}

export async function saveUsername(username: string): Promise<string> {
  const res = await api.api.account["sign-in"].username.$put({ json: { username } });
  if (res.status !== 200) throw await toApiError(res);
  return (await res.json()).username;
}

/** Leaves for Auth0's page for choosing a new password. */
export async function changePassword(): Promise<void> {
  const res = await api.api.account["sign-in"].password.$post();
  if (res.status !== 200) throw await toApiError(res);
  window.location.assign((await res.json()).redirectTo);
}

/** Leaves for Auth0's page for adding an authenticator app or a security key. */
export async function addSecondStep(): Promise<void> {
  const res = await api.api.account["sign-in"]["second-step"].$post();
  if (res.status !== 200) throw await toApiError(res);
  window.location.assign((await res.json()).redirectTo);
}

/** Removes a passkey or a second-step method from the person's login. */
export async function removeSignInMethod(id: string): Promise<void> {
  const res = await api.api.account["sign-in"].methods[":id"].$delete({ param: { id } });
  if (res.status !== 204) throw await toApiError(res);
}

/** Ends the session here and at Auth0, then leaves the page. */
export async function signOut(): Promise<void> {
  const res = await api.auth.logout.$post();
  if (res.status !== 200) throw await toApiError(res);
  forgetEverythingKept();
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
    const { events, rest } = parseChatEvents(buffered + value);
    buffered = rest;
    yield* events;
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

/*
 * Check-ins. The day in every call is the date on this device (see shared/day.ts).
 */

export async function fetchDay(day: string): Promise<DayRecord> {
  const res = await api.api.days[":day"].$get({ param: { day } });
  if (res.status !== 200) throw await toApiError(res);
  return (await res.json()).record;
}

export async function saveMorning(day: string, entry: MorningCheckIn): Promise<MorningCheckIn> {
  const res = await api.api.days[":day"].morning.$put({ param: { day }, json: entry });
  if (res.status !== 200) throw await toApiError(res);
  return (await res.json()).morning;
}

export async function saveEvening(
  day: string,
  entry: EveningReflection,
): Promise<EveningReflection> {
  const res = await api.api.days[":day"].evening.$put({ param: { day }, json: entry });
  if (res.status !== 200) throw await toApiError(res);
  return (await res.json()).evening;
}

export async function saveGratitude(day: string, content: string): Promise<void> {
  const res = await api.api.days[":day"].gratitude.$put({ param: { day }, json: { content } });
  if (res.status !== 200) throw await toApiError(res);
}

export type EntryKind = "morning" | "evening" | "gratitude";

export async function deleteEntry(day: string, kind: EntryKind): Promise<void> {
  const res = await api.api.days[":day"][kind].$delete({ param: { day } });
  if (res.status !== 200) throw await toApiError(res);
}

/** Ticks a habit for a day, or takes the tick back. */
export async function setHabitDone(day: string, id: string, done: boolean): Promise<void> {
  const habit = api.api.days[":day"].habits[":id"];
  const res = await (done
    ? habit.$put({ param: { day, id } })
    : habit.$delete({ param: { day, id } }));
  if (res.status !== 200) throw await toApiError(res);
}

export async function listHabits(): Promise<Habit[]> {
  const res = await api.api.habits.$get();
  if (res.status !== 200) throw await toApiError(res);
  return (await res.json()).habits;
}

export async function addHabit(input: {
  name: string;
  description: string | null;
  startedOn: string;
}): Promise<Habit> {
  const res = await api.api.habits.$post({ json: input });
  if (res.status !== 201) throw await toApiError(res);
  return (await res.json()).habit;
}

export async function changeHabit(
  id: string,
  changes: {
    name?: string;
    description?: string | null;
    /** Set it aside from this day. */
    setAsideOn?: string;
    /** Bring it back from this day. */
    bringBackOn?: string;
  },
): Promise<Habit> {
  const res = await api.api.habits[":id"].$patch({ param: { id }, json: changes });
  if (res.status !== 200) throw await toApiError(res);
  return (await res.json()).habit;
}

export async function deleteHabit(id: string): Promise<void> {
  const res = await api.api.habits[":id"].$delete({ param: { id } });
  if (res.status !== 200) throw await toApiError(res);
}

export async function fetchHistory(
  before: string,
): Promise<{ days: PastDay[]; nextBefore: string | null }> {
  const res = await api.api.history.$get({ query: { before } });
  if (res.status !== 200) throw await toApiError(res);
  return res.json();
}

export async function fetchProgress(today: string, days: ProgressRange): Promise<Progress> {
  const res = await api.api.progress.$get({ query: { today, days: String(days) } });
  if (res.status !== 200) throw await toApiError(res);
  return (await res.json()).progress;
}

/*
 * Reminders.
 */

/**
 * A person's reminder settings, and whether email and text messages can be sent for
 * their account.
 */
export interface Reminders {
  settings: ReminderSettings;
  email: EmailReadiness;
  sms: SmsReadiness;
}

export async function fetchReminders(): Promise<Reminders> {
  const res = await api.api.reminders.$get();
  if (res.status !== 200) throw await toApiError(res);
  return res.json();
}

export async function saveReminders(settings: {
  /** The zone the times are in. */
  timeZone: string;
  morning: ReminderTime;
  evening: ReminderTime;
  /** `agreedTo` is the version of the wording the person ticked, when switching email on. */
  email: { on: boolean; agreedTo?: string };
  /**
   * The same for text messages. Always sent, so that a save says what it means for them.
   * `number` goes with `agreedTo`: the mobile number the wording named, as the server
   * gave it.
   */
  sms: { on: boolean; agreedTo?: string; number?: string };
}): Promise<Reminders> {
  const res = await api.api.reminders.$put({ json: settings });
  if (res.status !== 200) throw await toApiError(res);
  return res.json();
}

/*
 * The phone number for text messages. Each of these acts at once and answers with
 * everything the Reminders page shows, as it now stands. The number and the code travel
 * in the body of the request, never in its address: addresses are written into logs.
 */

/**
 * Stores a number as the person's, not yet confirmed, and texts a code to it. Sent
 * again with the same number, it texts a new code and the old one stops working.
 */
export async function givePhoneNumber(number: string): Promise<Reminders> {
  const res = await api.api.reminders.phone.$put({ json: { number } });
  if (res.status !== 200) throw await toApiError(res);
  return res.json();
}

/** Confirms the number with the code that was texted to it. */
export async function confirmPhoneNumber(code: string): Promise<Reminders> {
  const res = await api.api.reminders.phone.confirm.$post({ json: { code } });
  if (res.status !== 200) throw await toApiError(res);
  return res.json();
}

/** Removes the number, which also switches text message reminders off. */
export async function removePhoneNumber(): Promise<Reminders> {
  const res = await api.api.reminders.phone.$delete();
  if (res.status !== 200) throw await toApiError(res);
  return res.json();
}

/**
 * Switches email reminders off for whoever was sent the link this value came in. Works
 * without being signed in. Call it only when the person has pressed the button: mail
 * scanners open every link in a message, and opening one must change nothing.
 */
export async function stopReminderEmails(token: string): Promise<void> {
  // Sent without saying which page it came from: that page's address holds the value
  // from the link, and a request's Referer is written into the hosting company's logs.
  const res = await api.api.reminders.stop.$post(
    { query: { t: token } },
    { init: { referrerPolicy: "no-referrer" } },
  );
  if (res.status !== 200) throw await toApiError(res);
}
