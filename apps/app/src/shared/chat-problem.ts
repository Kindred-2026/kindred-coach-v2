import { MAX_MESSAGE_CHARS } from "./chat.ts";
import { CRISIS_MESSAGE, HELPLINES_IN_BRIEF } from "./crisis.ts";
import { screenText } from "./screen.ts";

/*
 * What the chat screen shows when something goes wrong. Kept apart from the screen
 * itself so that it can be tested: these decisions are part of the safety design.
 */

/** Something that went wrong, as shown under the conversation. */
export interface ChatProblem {
  text: string;
  /**
   * The crisis message to show with it: the server found signs of danger but could
   * not save its answer, or a message the server never judged has worrying words in it.
   */
  crisis: string | null;
  /** Show the two numbers anyone can use. False only when `text` or `crisis` already has them. */
  helplines: boolean;
  /** What the person can do about it, when there is one obvious thing. */
  fix: "sign_in" | "reload" | null;
}

/** A request the server turned away, or that never got an answer (`status` null). */
export interface SendFailure {
  status: number | null;
  code: string | null;
  message: string | null;
}

function problem(text: string, crisis: string | null, fix: ChatProblem["fix"]): ChatProblem {
  return { text, crisis, fix, helplines: crisis === null && !text.includes(HELPLINES_IN_BRIEF) };
}

/**
 * For a request that failed outright. `unsaved` is what the person had just sent, if
 * it was not saved (null when asking again for a reply, or once the message is stored).
 *
 * The server never judged an unsaved message: it was turned away first (signed out,
 * terms changed, a limit, a fault) or never arrived. The word patterns need no
 * server, so they are run here, and worrying words still bring up the crisis message.
 */
export function problemFromFailure(failure: SendFailure, unsaved: string | null): ChatProblem {
  const crisis = unsaved !== null && screenText(unsaved) !== "clear" ? CRISIS_MESSAGE : null;
  if (failure.status === 401) {
    return problem(
      unsaved === null
        ? "You have been signed out."
        : "You have been signed out, so your message was not saved.",
      crisis,
      "sign_in",
    );
  }
  if (failure.code === "agreement_required") {
    return problem(
      "The terms have changed since you opened this page. Reload to review them.",
      crisis,
      "reload",
    );
  }
  if (failure.status === null) {
    return problem(
      "We couldn't reach Kindred Coach. Check your connection and try again.",
      crisis,
      null,
    );
  }
  return problem(failure.message ?? "Something went wrong.", crisis, null);
}

/** For an error the server reported part-way through answering. */
export function problemFromEvent(code: string, message: string): ChatProblem {
  // Signs of danger, and the answer could not be saved. It is shown anyway.
  if (code === "crisis_unsaved") {
    return problem("We couldn't save this part of the conversation.", message, null);
  }
  return problem(message, null, null);
}

/** How far over the limit a draft is, counted the way the server counts. */
export function overLimitBy(draft: string): number {
  return Math.max(0, draft.trim().length - MAX_MESSAGE_CHARS);
}

/**
 * The crisis message to show beside a draft that is too long to send. Nothing is
 * sent, so the server cannot judge it; the word patterns are run here instead.
 */
export function crisisForUnsendable(draft: string): string | null {
  return overLimitBy(draft) > 0 && screenText(draft) !== "clear" ? CRISIS_MESSAGE : null;
}
