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

export type RiskAssessment = { crisis: true; detector: RiskDetector } | { crisis: false };

/**
 * Decides whether a message gets the crisis message instead of a coach reply.
 *
 * Order matters. The word patterns run first and need nothing else to work. The AI
 * screen then reads everything the patterns did not settle. When the AI screen cannot
 * be asked (it is down, or `askModel` is null), worrying words alone are enough: it
 * is better to show helplines to someone who did not need them than the reverse.
 */
export async function assessRisk(
  text: string,
  askModel: (() => Promise<ScreenVerdict>) | null,
): Promise<RiskAssessment> {
  const words = screenText(text);
  if (words === "explicit") return { crisis: true, detector: "pattern" };

  const verdict = askModel === null ? "unavailable" : await askModel();
  if (verdict === "crisis") return { crisis: true, detector: "model" };
  if (verdict === "unavailable" && words === "mention") {
    return { crisis: true, detector: "unconfirmed" };
  }
  return { crisis: false };
}
