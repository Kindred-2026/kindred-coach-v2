/*
 * Signing in again, or reloading to agree to new terms, leaves the page. What the
 * person had written is kept in this tab for the way back, and removed once it has
 * been read. It never leaves the device.
 *
 * Reading and forgetting are separate so that reading can happen while a screen is
 * first drawn (which React may do twice) and forgetting once it is on screen.
 */

export function readKeptDraft(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

export function forgetKeptDraft(key: string): void {
  try {
    sessionStorage.removeItem(key);
  } catch {
    // Nothing to forget.
  }
}

export function keepDraft(key: string, draft: string): void {
  try {
    sessionStorage.setItem(key, draft);
  } catch {
    // Storage can be switched off. The draft is then lost, as it would have been.
  }
}

/**
 * Removes everything kept in this tab. Called when the person signs out or deletes
 * their account, so that nothing they wrote is left behind for whoever uses the tab next.
 */
export function forgetEverythingKept(): void {
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index--) {
      const key = sessionStorage.key(index);
      if (key?.startsWith("kindred.")) sessionStorage.removeItem(key);
    }
  } catch {
    // Nothing to forget.
  }
}
