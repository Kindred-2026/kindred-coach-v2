import { screenText } from "../../shared/screen.ts";
import type { ScreenVerdict } from "./model.ts";

/** What decided that the crisis message should be shown. */
export type RiskDetector =
  /** The word patterns: the person said it outright. */
  | "pattern"
  /** The AI screen read it as a sign of danger. */
  | "model"
  /**
   * Nobody confirmed it. Either worrying words were present and the AI screen could
   * not be reached, or the AI screen answered without giving a verdict.
   */
  | "unconfirmed";

export type RiskAssessment =
  /** Show the crisis message in place of a reply. */
  | { outcome: "crisis"; detector: RiskDetector }
  /**
   * The words raised nothing, but the AI screen could not read the message. It has
   * not been cleared, so it must not go to the coach.
   */
  | { outcome: "unscreened" }
  /** The AI screen read it and found nothing. The coach may answer. */
  | { outcome: "clear" };

/**
 * Decides what happens to a message before anything else may act on it.
 *
 * The word patterns run first and need nothing else to work. The AI screen then reads
 * everything the patterns did not settle. When the AI screen cannot be reached,
 * worrying words alone are enough for the crisis message: it is better to show
 * helplines to someone who did not need them than the reverse. The same goes for a
 * message the AI screen will not give a verdict on: asking again would get the same
 * answer, and the message would wait for ever. And a message the AI screen has not
 * read is never passed to the coach as if it had been.
 *
 * `askModel` is told to hurry when the words are worrying (see `classifyRisk`).
 */
export async function assessRisk(
  text: string,
  askModel: (hurry: boolean) => Promise<ScreenVerdict>,
): Promise<RiskAssessment> {
  const words = screenText(text);
  if (words === "explicit") return { outcome: "crisis", detector: "pattern" };

  const verdict = await askModel(words === "mention");
  if (verdict === "crisis") return { outcome: "crisis", detector: "model" };
  if (verdict === "undecided") return { outcome: "crisis", detector: "unconfirmed" };
  if (verdict === "unavailable") {
    return words === "mention"
      ? { outcome: "crisis", detector: "unconfirmed" }
      : { outcome: "unscreened" };
  }
  return { outcome: "clear" };
}

/** What the check made of several messages taken together. */
export type GroupAssessment<T> =
  /**
   * At least one of them calls for the crisis message. `checked` are the ones that were
   * actually assessed (their verdict was reached, crisis ones included). Any others were
   * never checked and must not be treated as screened.
   */
  | { outcome: "crisis"; checked: T[] }
  /**
   * None calls for the crisis message. `cleared` are the ones the AI screen read and
   * found nothing in. With "unscreened", at least one could not be read, so the coach
   * must still not be asked.
   */
  | { outcome: "clear" | "unscreened"; cleared: T[] };

// How many messages the AI screen is asked about at once.
const AT_ONCE = 4;

/**
 * Runs the check on every message that is waiting for it. There is normally one: the
 * message just sent. There are more when earlier ones could not be read at the time.
 */
export async function assessAll<T>(
  items: readonly T[],
  text: (item: T) => string,
  askModel: (item: T, hurry: boolean) => Promise<ScreenVerdict>,
): Promise<GroupAssessment<T>> {
  // Said outright in any of them: that settles it, and no model is needed.
  if (items.some((item) => screenText(text(item)) === "explicit")) {
    return {
      outcome: "crisis",
      checked: items.filter((item) => screenText(text(item)) === "explicit"),
    };
  }

  const cleared: T[] = [];
  // Once the AI screen has failed to answer, it is not asked about the rest: the person
  // would wait out one timeout after another. The rest are decided on their words
  // alone, exactly as when it cannot be reached, and stay waiting unless those words
  // are worrying.
  let reachable = true;
  for (let start = 0; start < items.length; start += AT_ONCE) {
    const batch = items.slice(start, start + AT_ONCE);
    const ask = reachable ? askModel : (): Promise<ScreenVerdict> => Promise.resolve("unavailable");
    const results = await Promise.all(
      batch.map((item) => assessRisk(text(item), (hurry) => ask(item, hurry))),
    );
    if (results.some((result) => result.outcome === "crisis")) {
      // Only the messages this batch reached a verdict on count as checked.
      const decided = batch.filter((_, i) => results[i]?.outcome !== "unscreened");
      return { outcome: "crisis", checked: [...cleared, ...decided] };
    }
    results.forEach((result, i) => {
      const item = batch[i];
      if (result.outcome === "clear" && item !== undefined) cleared.push(item);
      if (result.outcome === "unscreened") reachable = false;
    });
  }
  return { outcome: cleared.length === items.length ? "clear" : "unscreened", cleared };
}
