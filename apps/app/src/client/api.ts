import { hc, type InferResponseType } from "hono/client";
import type { AppType } from "../worker/app.ts";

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

/** Ends the session here and at Auth0, then leaves the page. */
export async function signOut(): Promise<void> {
  const res = await api.auth.logout.$post();
  if (res.status !== 200) throw await toApiError(res);
  window.location.assign((await res.json()).redirectTo);
}

export function signInUrl(): string {
  // Drop the "sign-in failed" marker so it is not carried into the page after a retry.
  const query = new URLSearchParams(window.location.search);
  query.delete("signin");
  const here = window.location.pathname + (query.size > 0 ? `?${query}` : "");
  return `/auth/login?return_to=${encodeURIComponent(here)}`;
}
