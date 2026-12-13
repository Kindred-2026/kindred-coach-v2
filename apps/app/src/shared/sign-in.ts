/**
 * How a person signs in, as the Account page shows it. The details are held by Auth0,
 * not in our database, and nothing here is secret: no password, no key, no code.
 */

/** A passkey saved on a phone, a computer or a password manager. */
export interface Passkey {
  id: string;
  /** What Auth0 calls it, usually the device or password manager. */
  name: string | null;
  addedAt: string | null;
}

/** "app": a code from an authenticator app. "key": a security key. "email": a code by email. */
export type SecondStepKind = "app" | "key" | "email";

/** One way of passing the second step when Auth0 asks for it. */
export interface SecondStep {
  /** Null for the code by email, which comes with a confirmed address and is not removable. */
  id: string | null;
  kind: SecondStepKind;
  name: string | null;
  addedAt: string | null;
}

export interface SignInSettings {
  /**
   * False when the login belongs to another company (signing in with Google, say).
   * Its password, passkeys and second step are changed there, not here.
   */
  managedHere: boolean;
  username: string | null;
  passkeys: Passkey[];
  secondSteps: SecondStep[];
}

/**
 * Someone who has set up a second step keeps at least this many ways of passing it,
 * so that losing a phone or a key does not lock them out.
 */
export const MIN_SECOND_STEPS = 2;

/** Changing how you sign in needs a sign-in no older than this. */
export const RECENT_SIGN_IN_SECONDS = 10 * 60;

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 30;

/**
 * Letters, digits, dot, dash and underscore, with at least one letter: a username must
 * not look like an email address or a phone number, because both can also be typed
 * into the same sign-in box.
 */
export function isUsername(value: string): boolean {
  return (
    value.length >= USERNAME_MIN &&
    value.length <= USERNAME_MAX &&
    /^[A-Za-z0-9._-]+$/.test(value) &&
    /[A-Za-z]/.test(value)
  );
}

/** True when one more removal would leave too few ways of passing the second step. */
export function mustKeepSecondStep(steps: readonly SecondStep[]): boolean {
  return steps.length <= MIN_SECOND_STEPS;
}
