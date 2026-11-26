import { CHECK_IN_SUPPORT_MESSAGE } from "./crisis.ts";
import { screenText } from "./screen.ts";

/**
 * What a check-in screen shows beside something the person has just written, if the
 * words in it are worrying: the helplines, in wording that fits a page nobody answers.
 *
 * Check-ins are not sent to any AI model, so only the word patterns can read them, and
 * they run in the browser: the helplines appear whether or not the entry could be
 * saved. Either kind of match is enough. With no AI screen to have the last word,
 * showing the helplines to someone who did not need them is the cheaper mistake.
 *
 * Nothing is stored or logged about the result.
 */
export function supportFor(writing: readonly (string | null | undefined)[]): string | null {
  const worrying = writing.some((text) => typeof text === "string" && screenText(text) !== "clear");
  return worrying ? CHECK_IN_SUPPORT_MESSAGE : null;
}
