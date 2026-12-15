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
 * Asks Auth0 for a Management API token using the app's own client credentials.
 * Auth0 counts issued tokens against a monthly allowance, so callers cache the
 * answer (see `createAuth0Management`). `AUTH0_DOMAIN` must be the tenant's own
 * domain, not a custom login domain.
 */
interface ManagementToken {
  token: string;
  expiresIn: number;
}

async function requestManagementToken(
  config: Auth0Config,
  fetchImpl: typeof fetch,
): Promise<ManagementToken> {
  const base = `https://${config.AUTH0_DOMAIN}`;
  const response = await fetchImpl(`${base}/oauth/token`, {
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
  if (!response.ok) throw new Auth0ManagementError(`auth0_token_${response.status}`);
  const body = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
  if (typeof body.access_token !== "string" || body.access_token === "") {
    throw new Auth0ManagementError("auth0_token_missing");
  }
  return {
    token: body.access_token,
    expiresIn: typeof body.expires_in === "number" ? body.expires_in : 0,
  };
}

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
  const { token } = await requestManagementToken(config, fetchImpl);
  const response = await fetchImpl(
    `https://${config.AUTH0_DOMAIN}/api/v2/users/${encodeURIComponent(sub)}`,
    { method: "DELETE", headers: { authorization: `Bearer ${token}` } },
  );
  if (!response.ok && response.status !== 404) {
    throw new Auth0ManagementError(`auth0_delete_user_${response.status}`);
  }
}

/**
 * True for a login Auth0 itself holds (email, username or phone with a password or a
 * passkey). A login held by another company, such as Google, has a different prefix,
 * and its password and second step are not ours to change.
 */
export function isAuth0Login(sub: string): boolean {
  return sub.startsWith("auth0|");
}

/** One entry of Auth0's list of a person's passkeys and second-step methods. */
export interface Auth0Method {
  id: string;
  /** Auth0's name for the kind: "passkey", "totp", "webauthn-roaming", "email", ... */
  type: string;
  name: string | null;
  createdAt: string | null;
}

export interface Auth0Login {
  username: string | null;
  /** The Auth0 connection the login lives in. Needed to change the username. */
  connection: string | null;
}

/**
 * The calls behind the Account page's "How you sign in". Every one is about a single
 * person, named by the Auth0 id of the session's own user; none takes an id from a
 * request.
 *
 * Needs these Management API permissions on the app's Auth0 application, besides
 * `delete:users`: `read:users`, `update:users`, `read:authentication_methods`,
 * `delete:authentication_methods`, `create:guardian_enrollment_tickets` and
 * `create:user_tickets` (see the README).
 *
 * The token is kept for the life of the isolate and reused until shortly before it
 * runs out: Auth0 counts the tokens it issues against a monthly allowance, and this
 * page would otherwise ask for one on every visit.
 */
export function createAuth0Management(fetchImpl: typeof fetch) {
  // The request for a token is kept, not just its answer, so that two calls made at
  // the same moment share one request.
  type Issued = Promise<{ token: string; goodUntil: number }>;
  let cached: { key: string; issued: Issued } | undefined;

  function tokenFor(config: Auth0Config): Issued {
    const key = `${config.AUTH0_DOMAIN}\n${config.AUTH0_CLIENT_ID}\n${config.AUTH0_CLIENT_SECRET}`;
    if (cached?.key === key) return cached.issued;
    const issued = requestManagementToken(config, fetchImpl).then((answer) => ({
      token: answer.token,
      // A minute of slack, so a token is never sent in its last moments.
      goodUntil: Date.now() + (answer.expiresIn - 60) * 1000,
    }));
    cached = { key, issued };
    // A request that failed is not kept: the next call asks again.
    issued.catch(() => forget(issued));
    return issued;
  }

  /** Drops the kept token, unless a newer one has already taken its place. */
  function forget(issued: Issued): void {
    if (cached?.issued === issued) cached = undefined;
  }

  /** `what` names the call in error codes, which are safe to log. */
  async function call(
    config: Auth0Config,
    what: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Response> {
    const send = async () => {
      let issued = tokenFor(config);
      let { token, goodUntil } = await issued;
      if (goodUntil <= Date.now()) {
        forget(issued);
        issued = tokenFor(config);
        ({ token, goodUntil } = await issued);
      }
      const response = await fetchImpl(`https://${config.AUTH0_DOMAIN}/api/v2${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      // Turned away (revoked, or the tenant's keys changed): do not offer it again.
      if (response.status === 401) forget(issued);
      return response;
    };
    let response = await send();
    // Once more, with a new token.
    if (response.status === 401) response = await send();
    if (response.status === 401 || response.status === 403 || response.status >= 500) {
      throw new Auth0ManagementError(`auth0_${what}_${response.status}`);
    }
    return response;
  }

  const user = (sub: string) => `/users/${encodeURIComponent(sub)}`;

  return {
    async login(config: Auth0Config, sub: string): Promise<Auth0Login> {
      const response = await call(
        config,
        "read_user",
        "GET",
        `${user(sub)}?fields=username,identities&include_fields=true`,
      );
      if (!response.ok) throw new Auth0ManagementError(`auth0_read_user_${response.status}`);
      const body = (await response.json()) as {
        username?: unknown;
        identities?: { provider?: unknown; connection?: unknown }[];
      };
      const own = body.identities?.find((identity) => identity.provider === "auth0");
      return {
        username: typeof body.username === "string" ? body.username : null,
        connection: typeof own?.connection === "string" ? own.connection : null,
      };
    },

    async methods(config: Auth0Config, sub: string): Promise<Auth0Method[]> {
      const response = await call(
        config,
        "read_methods",
        "GET",
        `${user(sub)}/authentication-methods`,
      );
      if (!response.ok) throw new Auth0ManagementError(`auth0_read_methods_${response.status}`);
      const body = (await response.json()) as unknown;
      // Auth0 answers with a bare list, or with the list under a key when totals are asked for.
      const list = Array.isArray(body)
        ? body
        : ((body as { authenticators?: unknown[] } | null)?.authenticators ?? []);
      const methods: Auth0Method[] = [];
      for (const item of list as Record<string, unknown>[]) {
        if (typeof item.id !== "string" || typeof item.type !== "string") continue;
        // Started and never finished: not something the person can use.
        if (item.confirmed === false) continue;
        methods.push({
          id: item.id,
          type: item.type,
          name: typeof item.name === "string" && item.name !== "" ? item.name : null,
          createdAt: typeof item.created_at === "string" ? item.created_at : null,
        });
      }
      return methods;
    },

    /** Succeeds if the method is already gone. */
    async removeMethod(config: Auth0Config, sub: string, methodId: string): Promise<void> {
      const response = await call(
        config,
        "remove_method",
        "DELETE",
        `${user(sub)}/authentication-methods/${encodeURIComponent(methodId)}`,
      );
      if (!response.ok && response.status !== 404) {
        throw new Auth0ManagementError(`auth0_remove_method_${response.status}`);
      }
    },

    /** False when Auth0 will not have the name: taken by someone else, or not allowed. */
    async setUsername(
      config: Auth0Config,
      sub: string,
      connection: string,
      username: string,
    ): Promise<boolean> {
      const response = await call(config, "set_username", "PATCH", user(sub), {
        username,
        connection,
      });
      if (response.ok) return true;
      if (response.status === 400 || response.status === 409) return false;
      throw new Auth0ManagementError(`auth0_set_username_${response.status}`);
    },

    /**
     * The address of Auth0's own page for adding a second step. Works once, for a few
     * days at most, and only for this person.
     */
    async secondStepSetupLink(config: Auth0Config, sub: string): Promise<string> {
      const response = await call(config, "setup_ticket", "POST", "/guardian/enrollments/ticket", {
        user_id: sub,
        send_mail: false,
        // Without this Auth0 refuses anyone who already has one method, and adding a
        // second is the whole point.
        allow_multiple_enrollments: true,
      });
      if (!response.ok) throw new Auth0ManagementError(`auth0_setup_ticket_${response.status}`);
      return ticketUrl(await response.json(), "ticket_url", config, "auth0_setup_ticket_missing");
    },

    /**
     * The address of Auth0's own page for choosing a new password. Works once, for ten
     * minutes, and sends the person back to `returnTo` afterwards.
     */
    async passwordChangeLink(config: Auth0Config, sub: string, returnTo: string): Promise<string> {
      const response = await call(config, "password_ticket", "POST", "/tickets/password-change", {
        user_id: sub,
        result_url: returnTo,
        ttl_sec: 600,
        mark_email_as_verified: false,
        includeEmailInRedirect: false,
      });
      if (!response.ok) throw new Auth0ManagementError(`auth0_password_ticket_${response.status}`);
      return ticketUrl(await response.json(), "ticket", config, "auth0_password_ticket_missing");
    },
  };
}

export type Auth0Management = ReturnType<typeof createAuth0Management>;

/**
 * The browser is about to be sent to this address, so it must be on the tenant itself
 * and nowhere else, whatever the response says.
 */
function ticketUrl(body: unknown, field: string, config: Auth0Config, missing: string): string {
  const value = (body as Record<string, unknown> | null)?.[field];
  if (typeof value !== "string") throw new Auth0ManagementError(missing);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Auth0ManagementError(missing);
  }
  if (url.protocol !== "https:" || url.host !== config.AUTH0_DOMAIN) {
    throw new Auth0ManagementError(missing);
  }
  return url.href;
}
