import type { ScreenVerdict } from "./model.ts";
import { screenText } from "./screen.ts";

/** What decided that the crisis message should be shown. */
export type RiskDetector =
  /** The word patterns: the person said it outright. */
  | "pattern"
  /** The AI screen read it as a sign of danger. */
  | "model"
  /** Worrying words were present and the AI screen could not be asked. */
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
 * helplines to someone who did not need them than the reverse. And a message the AI
 * screen has not read is never passed to the coach as if it had been.
 */
export async function assessRisk(
  text: string,
  askModel: () => Promise<ScreenVerdict>,
): Promise<RiskAssessment> {
  const words = screenText(text);
  if (words === "explicit") return { outcome: "crisis", detector: "pattern" };

  const verdict = await askModel();
  if (verdict === "crisis") return { outcome: "crisis", detector: "model" };
  if (verdict === "unavailable") {
    return words === "mention"
      ? { outcome: "crisis", detector: "unconfirmed" }
      : { outcome: "unscreened" };
  }
  return { outcome: "clear" };
}
