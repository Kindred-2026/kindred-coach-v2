import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { type ChatEvent, type ChatMessage, MAX_MESSAGE_CHARS } from "../../shared/chat.ts";
import {
  type ChatProblem,
  crisisForUnsendable,
  overLimitBy,
  problemFromEvent,
  problemFromFailure,
} from "../../shared/chat-problem.ts";
import { HELPLINES_IN_BRIEF } from "../../shared/crisis.ts";
import {
  ApiError,
  type ConversationSummary,
  deleteConversation,
  fetchConversation,
  listConversations,
  retryChatReply,
  sendChatMessage,
  signInUrl,
} from "../api.ts";
import { AlwaysThere, CrisisSupport } from "../components/crisis-support.tsx";
import { forgetKeptDraft, keepDraft, readKeptDraft } from "../kept-draft.ts";
import { useProfile } from "../session.ts";

const conversationsKey = ["chat", "conversations"] as const;
const messagesKey = (id: string) => ["chat", "messages", id] as const;

const quietButton =
  "rounded-full border border-stone-300 bg-white/70 px-3.5 py-1.5 text-sm font-medium text-stone-700 shadow-sm shadow-stone-900/5 hover:bg-stone-100 disabled:opacity-60 dark:border-stone-700 dark:bg-stone-900/60 dark:text-stone-200 dark:hover:bg-stone-800";

/** A message on its way to the coach, and the reply as it is being written. */
interface Turn {
  /** What the person just sent, until the server confirms it is stored. */
  outgoing: string | null;
  reply: string;
}

/*
 * Signing in again, or reloading to agree to new terms, leaves the page. What was in
 * the message box is kept in this tab for the way back, and removed once it is read.
 *
 * Signing in again can bring someone else back: another account, in the same tab. So
 * the draft is kept with the id of the person who wrote it, and is put back only for
 * that person. Anyone else finds an empty box, and the draft is removed unread.
 */
const KEPT_DRAFT = "kindred.draft";
function keptDraftFor(ownerId: string): string {
  const kept = readKeptDraft(KEPT_DRAFT);
  if (kept === null) return "";
  try {
    const { owner, text } = JSON.parse(kept) as { owner?: unknown; text?: unknown };
    return owner === ownerId && typeof text === "string" ? text : "";
  } catch {
    // Not something this screen wrote, or written before drafts named their owner.
    return "";
  }
}
function keepDraftFor(ownerId: string, draft: string): void {
  if (draft.trim() !== "") keepDraft(KEPT_DRAFT, JSON.stringify({ owner: ownerId, text: draft }));
}

/**
 * The conversation with the coach. It opens on the most recent conversation, or on
 * an empty one for someone new.
 */
export function Coach() {
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: conversationsKey, queryFn: listConversations });

  // undefined: show the most recent conversation. null: a new, empty one.
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  const activeId = chosen === undefined ? (list.data?.[0]?.id ?? null) : chosen;

  const thread = useQuery({
    queryKey: messagesKey(activeId ?? "none"),
    queryFn: () => fetchConversation(activeId ?? ""),
    enabled: activeId !== null,
    // This screen adds messages to the cached list itself as they arrive.
    staleTime: Number.POSITIVE_INFINITY,
  });
  const messages = activeId === null ? [] : (thread.data ?? []);

  const me = useProfile().id;
  // Read while first drawn, removed once on screen: whoever it belonged to, it has
  // been either put back or turned away.
  const [draft, setDraft] = useState(() => keptDraftFor(me));
  useEffect(() => forgetKeptDraft(KEPT_DRAFT), []);
  const [turn, setTurn] = useState<Turn | null>(null);
  const [problem, setProblem] = useState<ChatProblem | null>(null);
  const busy = turn !== null;

  const append = (id: string, message: ChatMessage) =>
    queryClient.setQueryData<ChatMessage[]>(messagesKey(id), (old = []) =>
      old.some((existing) => existing.id === message.id) ? old : [...old, message],
    );

  /** Follows one answer from the server to its end, updating the screen as it goes. */
  async function follow(events: AsyncGenerator<ChatEvent>, outgoing: string | null) {
    setProblem(null);
    setTurn({ outgoing, reply: "" });
    let id = activeId;
    let stored = outgoing === null;
    let finished = false;
    try {
      for await (const event of events) {
        if (event.event === "accepted") {
          id = event.data.conversationId;
          stored = true;
          append(id, event.data.message);
          setChosen(id);
          setTurn((current) => current && { ...current, outgoing: null });
        } else if (event.event === "delta") {
          const { text } = event.data;
          setTurn((current) => current && { ...current, reply: current.reply + text });
        } else if (event.event === "reply") {
          if (id !== null) append(id, event.data.message);
          finished = true;
        } else {
          finished = true;
          // Another message was sent before this reply finished, here or in another
          // tab. Show what is on record now, where that message is being answered.
          if (event.data.code === "superseded" && id !== null) {
            await queryClient.invalidateQueries({ queryKey: messagesKey(id) });
          } else {
            // If the message itself was not saved, give the words back.
            if (!stored && outgoing !== null) {
              setDraft((typed) => (typed === "" ? outgoing : typed));
            }
            setProblem(problemFromEvent(event.data.code, event.data.message));
          }
        }
      }
      if (!finished) {
        setProblem(
          problemFromEvent("interrupted", "The reply was interrupted. You can ask for it again."),
        );
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === "already_answered" && id !== null) {
        // The reply arrived after all (for example it finished after the page was closed).
        await queryClient.invalidateQueries({ queryKey: messagesKey(id) });
      } else {
        // Nothing was saved, so give the words back instead of losing them.
        // Unless they have already started on something else.
        if (!stored && outgoing !== null) setDraft((typed) => (typed === "" ? outgoing : typed));
        setProblem(
          problemFromFailure(
            err instanceof ApiError
              ? { status: err.status, code: err.code, message: err.message }
              : { status: null, code: null, message: null },
            stored ? null : outgoing,
          ),
        );
      }
    } finally {
      setTurn(null);
      void queryClient.invalidateQueries({ queryKey: conversationsKey });
    }
  }

  const tooLongBy = overLimitBy(draft);
  // A draft that is too long is never sent, so the server never judges it.
  const unsendableCrisis = useMemo(() => crisisForUnsendable(draft), [draft]);

  function send() {
    const content = draft.trim();
    if (content === "" || busy || tooLongBy > 0) return;
    setDraft("");
    void follow(sendChatMessage(content, activeId), content);
  }

  // A message with nothing after it never got its reply: the model was unreachable,
  // or the page was closed part-way.
  const unanswered = !busy && activeId !== null && messages.at(-1)?.role === "user";

  const end = useRef<HTMLDivElement>(null);
  const messageCount = messages.length;
  const replyLength = turn?.reply.length ?? 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll whenever something is added
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [messageCount, replyLength, busy]);

  const inputId = useId();

  // Loading and error screens are only for when there is nothing to show. A failed
  // refresh in the background must not take the conversation, the message box or the
  // helplines off the screen.
  if (list.isPending || (activeId !== null && thread.isPending)) {
    return (
      <div>
        <p role="status" className="text-stone-500">
          Loading…
        </p>
        <AlwaysThere />
      </div>
    );
  }
  if (list.data === undefined || (activeId !== null && thread.data === undefined)) {
    return (
      <div role="alert">
        <p className="font-medium">We couldn't load your conversations.</p>
        <p className="mt-1 text-sm text-stone-600 dark:text-stone-400">
          Nothing has been lost. Check your connection and try again.
        </p>
        <button
          type="button"
          className={`${quietButton} mt-3`}
          onClick={() => {
            void list.refetch();
            void thread.refetch();
          }}
        >
          Try again
        </button>
        <AlwaysThere />
      </div>
    );
  }

  const empty = messages.length === 0 && !busy;

  return (
    <div className="flex flex-col">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-3xl">Coach</h1>
        {!empty && (
          <button
            type="button"
            className={quietButton}
            disabled={busy}
            onClick={() => {
              setChosen(null);
              setProblem(null);
            }}
          >
            New conversation
          </button>
        )}
      </div>

      {empty && (
        <div className="mt-6">
          <p className="font-display text-xl">What's on your mind?</p>
          <p className="mt-1 text-sm text-stone-600 dark:text-stone-400">
            Kindred is an AI coach for talking things through. It isn't medical care, it can be
            wrong, and it only knows what you tell it here.
          </p>
        </div>
      )}

      <div role="log" aria-label="Conversation" className="mt-6 space-y-4">
        {messages.map((message) => (
          <Bubble key={message.id} message={message} />
        ))}
        {turn?.outgoing != null && <Said by="user">{turn.outgoing}</Said>}
      </div>

      {/* Kept out of the log so a screen reader hears the finished reply once, not each word. */}
      {turn !== null && (
        <div className="mt-4">
          <p role="status" className="sr-only">
            Kindred is writing a reply.
          </p>
          <div aria-hidden="true">
            <Said by="assistant">{turn.reply === "" ? "…" : turn.reply}</Said>
          </div>
        </div>
      )}

      {problem !== null && (
        <div role="alert" className="mt-4 space-y-3">
          {problem.crisis !== null && <CrisisSupport text={problem.crisis} />}
          <p className="text-sm text-red-700 dark:text-red-400">
            {problem.text}{" "}
            {problem.fix === "sign_in" && (
              <a href={signInUrl()} className="underline" onClick={() => keepDraftFor(me, draft)}>
                Sign in again
              </a>
            )}
            {problem.fix === "reload" && (
              <button
                type="button"
                className="underline"
                onClick={() => {
                  keepDraftFor(me, draft);
                  window.location.reload();
                }}
              >
                Reload
              </button>
            )}
          </p>
          {problem.fix !== null && draft.trim() !== "" && (
            <p className="text-sm">What you have written will still be in the box afterwards.</p>
          )}
          {/* No reply is coming, so the two numbers anyone can use go with the news. */}
          {problem.helplines && <p className="text-sm">{HELPLINES_IN_BRIEF}</p>}
        </div>
      )}
      {unanswered && activeId !== null && (
        <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
          {problem === null && (
            <p className="text-stone-600 dark:text-stone-400">
              Kindred hasn't replied to your last message.
            </p>
          )}
          <button
            type="button"
            className={quietButton}
            onClick={() => void follow(retryChatReply(activeId), null)}
          >
            Ask for a reply
          </button>
        </div>
      )}
      <div ref={end} />

      <form
        className="sticky bottom-0 -mx-4 mt-6 border-t border-stone-200/70 bg-stone-50/85 px-4 pb-4 pt-3 backdrop-blur-md dark:border-stone-800/70 dark:bg-stone-950/80"
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        <label htmlFor={inputId} className="sr-only">
          Message to Kindred
        </label>
        <div className="flex items-end gap-2">
          <textarea
            id={inputId}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              // Enter sends; Shift+Enter starts a new line. Not while a word is being
              // composed, as with Chinese or Japanese input.
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                send();
              }
            }}
            rows={2}
            // No `maxLength`: it would cut a long paste short without a word, and the
            // part cut off would never be sent or checked.
            aria-invalid={tooLongBy > 0}
            aria-describedby={tooLongBy > 0 ? `${inputId}-too-long` : undefined}
            placeholder="Write a message"
            className="min-h-12 flex-1 resize-y rounded-2xl border border-stone-300 bg-white px-4 py-2.5 shadow-sm shadow-stone-900/5 focus:border-brand dark:border-stone-700 dark:bg-stone-900"
          />
          <button
            type="submit"
            disabled={busy || draft.trim() === "" || tooLongBy > 0}
            className="rounded-full bg-brand px-5 py-2.5 font-medium text-white shadow-sm shadow-brand/30 hover:bg-brand-strong disabled:opacity-60"
          >
            {busy ? "Sending…" : "Send"}
          </button>
        </div>
        {tooLongBy > 0 && (
          <div id={`${inputId}-too-long`} className="mt-2 text-sm text-red-700 dark:text-red-400">
            {/* The sentence that is announced does not change as the person types. */}
            <p role="status">
              That is over the limit of {MAX_MESSAGE_CHARS.toLocaleString("en-CA")} characters, so
              it has not been sent. Nothing has been cut off. Shorten it, or send it in parts.
            </p>
            <p>{tooLongBy.toLocaleString("en-CA")} characters over.</p>
          </div>
        )}
        {unsendableCrisis !== null && (
          <div className="mt-2">
            <CrisisSupport text={unsendableCrisis} />
          </div>
        )}
        <AlwaysThere />
      </form>

      <Earlier
        conversations={list.data.filter((conversation) => conversation.id !== activeId)}
        disabled={busy}
        onOpen={(id) => {
          setChosen(id);
          setProblem(null);
        }}
      />
    </div>
  );
}

function Bubble({ message }: { message: ChatMessage }) {
  if (message.role === "crisis_support") return <CrisisSupport text={message.content} />;
  return (
    <Said by={message.role}>
      {message.content}
      {message.truncated && (
        <span className="mt-1 block text-xs opacity-70">This reply was cut short.</span>
      )}
    </Said>
  );
}

function Said({ by, children }: { by: "user" | "assistant"; children: React.ReactNode }) {
  const mine = by === "user";
  return (
    <div className={`flex ${mine ? "justify-end" : "justify-start"}`}>
      <div
        className={`max-w-[85%] whitespace-pre-wrap break-words px-4 py-2.5 leading-relaxed shadow-sm ${
          mine
            ? "rounded-2xl rounded-br-md bg-brand text-white shadow-brand/20"
            : "rounded-2xl rounded-bl-md border border-stone-200/80 bg-white shadow-stone-900/5 dark:border-stone-800 dark:bg-stone-900"
        }`}
      >
        <span className="sr-only">{mine ? "You: " : "Kindred: "}</span>
        {children}
      </div>
    </div>
  );
}

const when = new Intl.DateTimeFormat("en-CA", { dateStyle: "medium", timeStyle: "short" });

/** Past conversations, each of which can be reopened or deleted for good. */
function Earlier({
  conversations,
  disabled,
  onOpen,
}: {
  conversations: ConversationSummary[];
  disabled: boolean;
  onOpen: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: deleteConversation,
    onSuccess: (_, id) => {
      setConfirming(null);
      queryClient.removeQueries({ queryKey: messagesKey(id) });
      return queryClient.invalidateQueries({ queryKey: conversationsKey });
    },
  });

  if (conversations.length === 0) return null;

  return (
    <details className="mt-8 border-t border-stone-200 pt-4 dark:border-stone-800">
      <summary className="cursor-pointer text-sm font-medium text-stone-600 dark:text-stone-400">
        Earlier conversations ({conversations.length})
      </summary>
      <ul className="mt-3 space-y-2 text-sm">
        {conversations.map((conversation) => (
          <li key={conversation.id} className="flex flex-wrap items-center gap-2">
            <span className="flex-1">
              {when.format(new Date(conversation.updatedAt))}
              <span className="text-stone-500"> · {conversation.messageCount} messages</span>
            </span>
            {confirming === conversation.id ? (
              <>
                <span>Delete for good?</span>
                <button
                  type="button"
                  className="rounded-full bg-red-700 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-50"
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(conversation.id)}
                >
                  {remove.isPending ? "Deleting…" : "Delete"}
                </button>
                <button type="button" className={quietButton} onClick={() => setConfirming(null)}>
                  Cancel
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className={quietButton}
                  disabled={disabled}
                  onClick={() => onOpen(conversation.id)}
                >
                  Open
                </button>
                <button
                  type="button"
                  className={quietButton}
                  onClick={() => setConfirming(conversation.id)}
                >
                  Delete
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      {remove.isError && (
        <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-400">
          That conversation was not deleted. Please try again.
        </p>
      )}
    </details>
  );
}
