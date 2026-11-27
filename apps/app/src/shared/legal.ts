import { isServedRegion } from "./regions.ts";

/**
 * Identifies the Terms of Use and Privacy Policy text a person agreed to.
 *
 * Change it whenever either page changes in a way people should be told about:
 * a new kind of information collected, a new company handling it, a new purpose.
 * Everyone is then asked to agree again before they can carry on using the app.
 */
export const CONSENT_VERSION = "2026-11-27-draft-3";

/** Where privacy questions and requests go. Shown on the privacy page. */
export const PRIVACY_CONTACT_EMAIL = "kindredaicoach@gmail.com";

/** The separate things a person agrees to. Each is recorded on its own row. */
export const CONSENT_KINDS = ["terms", "health_information"] as const;
export type ConsentKind = (typeof CONSENT_KINDS)[number];

/**
 * True once someone has confirmed they are an adult, lives where the service is
 * offered, and has agreed to the current text. Until then the app shows only the
 * agreement screen, and nothing about their health is collected.
 */
export function isOnboarded(user: {
  region: string | null;
  adultConfirmedAt: Date | string | null;
  consentVersion: string | null;
}): boolean {
  return (
    user.adultConfirmedAt !== null &&
    user.consentVersion === CONSENT_VERSION &&
    isServedRegion(user.region)
  );
}
