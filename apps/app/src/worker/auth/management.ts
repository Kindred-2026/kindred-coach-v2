import type { Bindings } from "../env.ts";

type Auth0Config = Pick<Bindings, "AUTH0_DOMAIN" | "AUTH0_CLIENT_ID" | "AUTH0_CLIENT_SECRET">;

/** A failed call to Auth0's management API. `code` is safe to log and to store. */
export class Auth0ManagementError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "Auth0ManagementError";
  }
}

/**
 * How long Auth0 is given to answer one request. A request that gets no answer in
 * time throws, and the caller records it as Auth0 being unreachable.
 */
const ANSWER_TIMEOUT = 10 * 1000;

/**
 * Removes a person's login from Auth0. Succeeds if the login is already gone.
 *
 * The app's own Auth0 application must be authorised for the Auth0 Management API
 * with the `delete:users` permission (see the README). `AUTH0_DOMAIN` must be the
 * tenant's own domain, not a custom login domain.
 */
export async function deleteAuth0User(
  config: Auth0Config,
  sub: string,
  fetchImpl: typeof fetch,
): Promise<void> {
  const base = `https://${config.AUTH0_DOMAIN}`;

  const tokenResponse = await fetchImpl(`${base}/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      grant_type: "client_credentials",
      client_id: config.AUTH0_CLIENT_ID,
      client_secret: config.AUTH0_CLIENT_SECRET,
      audience: `${base}/api/v2/`,
    }),
    signal: AbortSignal.timeout(ANSWER_TIMEOUT),
  });
  if (!tokenResponse.ok) throw new Auth0ManagementError(`auth0_token_${tokenResponse.status}`);
  const token = ((await tokenResponse.json()) as { access_token?: unknown }).access_token;
  if (typeof token !== "string" || token === "") {
    throw new Auth0ManagementError("auth0_token_missing");
  }

  const response = await fetchImpl(`${base}/api/v2/users/${encodeURIComponent(sub)}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(ANSWER_TIMEOUT),
  });
  if (!response.ok && response.status !== 404) {
    throw new Auth0ManagementError(`auth0_delete_user_${response.status}`);
  }
}
