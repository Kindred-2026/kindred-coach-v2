import { createHash, randomUUID } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

export const AUTH0_DOMAIN = "auth.test";
export const CLIENT_ID = "test-client-id";
export const CLIENT_SECRET = "test-client-secret";
const ISSUER = `https://${AUTH0_DOMAIN}/`;

export interface FakeIdentity {
  sub: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
  /** When Auth0 last checked the person, in seconds. Set by `approve`, or by a test. */
  auth_time?: number;
}

/** A passkey or second-step method, as Auth0's management API lists it. */
export interface FakeMethod {
  id: string;
  type: string;
  name?: string;
  created_at?: string;
  confirmed?: boolean;
}

/** What Auth0 holds about one login, beyond what it puts in the ID token. */
export interface FakeLogin {
  username?: string;
  methods: FakeMethod[];
}

const DATABASE_CONNECTION = "Username-Password-Authentication";

interface PendingCode {
  identity: FakeIdentity;
  codeChallenge: string;
  nonce: string | null;
  sid: string;
}

/**
 * A stand-in for Auth0 that speaks real OpenID Connect: discovery, signing keys,
 * the authorization-code exchange with PKCE, and signed logout tokens. The app is
 * given this object's `fetch` in place of the network, so the sign-in code under
 * test is exactly what runs in production, with nothing switched off.
 */
export async function createFakeAuth0() {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "test-key", alg: "RS256", use: "sig" };
  const codes = new Map<string, PendingCode>();
  const requests: string[] = [];
  const network = { down: false };
  // Whether the app has been granted permission to delete users, as set in the Auth0 dashboard.
  const management = { authorised: true };
  const managementTokens = new Set<string>();
  const deletedUsers: string[] = [];
  // The management API's view of each login, by Auth0 user id. Tests fill it in.
  const logins = new Map<string, FakeLogin>();
  // The one-time pages Auth0 was asked to open, and for whom.
  const tickets: { kind: "password" | "second_step"; sub: string; resultUrl?: string }[] = [];
  // Set to a host to make Auth0 answer with a ticket that leads somewhere else.
  const ticketHost: { override: string | null } = { override: null };
  const loginOf = (sub: string): FakeLogin => {
    let login = logins.get(sub);
    if (!login) {
      login = { methods: [] };
      logins.set(sub, login);
    }
    return login;
  };

  const sign = (claims: Record<string, unknown>) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "test-key" })
      .setIssuer(ISSUER)
      .setAudience(CLIENT_ID)
      .setIssuedAt()
      .setExpirationTime("10m")
      .sign(privateKey);

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  const fetchImpl: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    requests.push(`${request.method} ${url.pathname}`);
    if (network.down) throw new TypeError("fetch failed");
    if (url.host !== AUTH0_DOMAIN) throw new Error(`Unexpected outbound request to ${url.host}`);

    if (url.pathname === "/.well-known/openid-configuration") {
      return json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}authorize`,
        token_endpoint: `${ISSUER}oauth/token`,
        jwks_uri: `${ISSUER}.well-known/jwks.json`,
        end_session_endpoint: `${ISSUER}oidc/logout`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
        backchannel_logout_supported: true,
        backchannel_logout_session_supported: true,
      });
    }

    if (url.pathname === "/.well-known/jwks.json") return json({ keys: [jwk] });

    if (url.pathname === "/oauth/token" && request.method === "POST") {
      const raw = await request.text();
      const form = request.headers.get("content-type")?.includes("json")
        ? new URLSearchParams(JSON.parse(raw) as Record<string, string>)
        : new URLSearchParams(raw);

      if (form.get("grant_type") === "client_credentials") {
        const known =
          form.get("client_id") === CLIENT_ID && form.get("client_secret") === CLIENT_SECRET;
        if (!known) return json({ error: "access_denied" }, 401);
        if (!management.authorised || form.get("audience") !== `${ISSUER}api/v2/`) {
          return json({ error: "access_denied" }, 403);
        }
        const token = `mgmt-${randomUUID()}`;
        managementTokens.add(token);
        return json({ access_token: token, token_type: "Bearer", expires_in: 86400 });
      }

      const code = form.get("code") ?? "";
      const pending = codes.get(code);
      codes.delete(code);
      if (!pending) return json({ error: "invalid_grant" }, 400);
      const verifier = form.get("code_verifier") ?? "";
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      if (challenge !== pending.codeChallenge) return json({ error: "invalid_grant" }, 400);
      const idToken = await sign({
        ...pending.identity,
        sid: pending.sid,
        ...(pending.nonce ? { nonce: pending.nonce } : {}),
      });
      return json({
        access_token: `at-${randomUUID()}`,
        token_type: "Bearer",
        expires_in: 3600,
        id_token: idToken,
        scope: "openid profile email",
      });
    }

    if (url.pathname.startsWith("/api/v2/")) {
      const token = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
      if (!managementTokens.has(token)) return json({ error: "Unauthorized" }, 401);
      // A permission taken away in the dashboard after the token was issued.
      if (!management.authorised) return json({ error: "Forbidden" }, 403);
      const ticketOrigin = `https://${ticketHost.override ?? AUTH0_DOMAIN}`;

      if (url.pathname === "/api/v2/guardian/enrollments/ticket" && request.method === "POST") {
        const body = (await request.json()) as { user_id: string };
        tickets.push({ kind: "second_step", sub: body.user_id });
        const id = randomUUID();
        return json({ ticket_id: id, ticket_url: `${ticketOrigin}/mfa/enrollment?ticket=${id}` });
      }

      if (url.pathname === "/api/v2/tickets/password-change" && request.method === "POST") {
        const body = (await request.json()) as { user_id: string; result_url?: string };
        tickets.push({
          kind: "password",
          sub: body.user_id,
          ...(body.result_url === undefined ? {} : { resultUrl: body.result_url }),
        });
        return json({ ticket: `${ticketOrigin}/u/reset-verify?ticket=${randomUUID()}#` }, 201);
      }

      const [, encodedSub, part, encodedMethodId] =
        /^\/api\/v2\/users\/([^/]+)(?:\/(authentication-methods)(?:\/([^/]+))?)?$/.exec(
          url.pathname,
        ) ?? [];
      if (encodedSub === undefined) return json({ error: "not_found" }, 404);
      const sub = decodeURIComponent(encodedSub);

      if (part === undefined && request.method === "DELETE") {
        deletedUsers.push(sub);
        logins.delete(sub);
        return new Response(null, { status: 204 });
      }

      if (part === undefined && request.method === "GET") {
        const login = loginOf(sub);
        const provider = sub.split("|")[0] ?? "";
        return json({
          ...(login.username === undefined ? {} : { username: login.username }),
          identities: [
            {
              provider,
              connection: provider === "auth0" ? DATABASE_CONNECTION : provider,
              isSocial: provider !== "auth0",
            },
          ],
        });
      }

      if (part === undefined && request.method === "PATCH") {
        const body = (await request.json()) as { username?: string; connection?: string };
        if (body.connection !== DATABASE_CONNECTION || body.username === undefined) {
          return json({ statusCode: 400, message: "Payload validation error" }, 400);
        }
        const wanted = body.username.toLowerCase();
        for (const [other, login] of logins) {
          if (other !== sub && login.username?.toLowerCase() === wanted) {
            return json(
              { statusCode: 400, message: "The specified new username already exists" },
              400,
            );
          }
        }
        loginOf(sub).username = body.username;
        return json({ user_id: sub, username: body.username });
      }

      if (part === "authentication-methods" && encodedMethodId === undefined) {
        if (request.method === "GET") return json(loginOf(sub).methods);
        return json({ error: "not_found" }, 404);
      }

      if (part === "authentication-methods" && request.method === "DELETE") {
        const login = loginOf(sub);
        const methodId = decodeURIComponent(encodedMethodId ?? "");
        const before = login.methods.length;
        login.methods = login.methods.filter((method) => method.id !== methodId);
        if (login.methods.length === before) return json({ error: "not_found" }, 404);
        return new Response(null, { status: 204 });
      }

      return json({ error: "not_found" }, 404);
    }

    return json({ error: "not_found" }, 404);
  };

  return {
    fetch: fetchImpl,
    requests,
    /** Set `down` to true to make every call to Auth0 fail, as in an outage. */
    network,
    management,
    /** The Auth0 user ids the app has asked Auth0 to delete. */
    deletedUsers,
    /** What Auth0 holds about a login: its username, passkeys and second-step methods. */
    login: loginOf,
    /** The one-time pages the app asked Auth0 to open. */
    tickets,
    ticketHost,
    /** Forgets every login, ticket and issued management token, as between tests. */
    resetManagement() {
      logins.clear();
      tickets.length = 0;
      ticketHost.override = null;
      managementTokens.clear();
    },
    /**
     * Plays the part of the Auth0 login page: given the URL the app redirected the
     * browser to, "signs in" as `identity` and returns the query string Auth0 would
     * send the browser back with.
     */
    approve(authorizeUrl: string, identity: FakeIdentity): { query: string; sid: string } {
      const url = new URL(authorizeUrl);
      const codeChallenge = url.searchParams.get("code_challenge");
      const state = url.searchParams.get("state");
      if (url.searchParams.get("code_challenge_method") !== "S256" || !codeChallenge) {
        throw new Error("Authorization request did not use PKCE (S256)");
      }
      const code = randomUUID();
      const sid = `sid-${randomUUID()}`;
      // Asked to check the person again (`max_age`), Auth0 does, and says when it did.
      // Otherwise it may be going on a sign-in from earlier, and here it does not say.
      const checkedAgain = url.searchParams.has("max_age");
      codes.set(code, {
        identity: checkedAgain
          ? { ...identity, auth_time: Math.floor(Date.now() / 1000) }
          : identity,
        codeChallenge,
        nonce: url.searchParams.get("nonce"),
        sid,
      });
      const query = new URLSearchParams({ code, ...(state ? { state } : {}) });
      return { query: query.toString(), sid };
    },
    /** A back-channel logout token, as Auth0 sends when a session ends on its side. */
    logoutToken(claims: { sid?: string; sub?: string }): Promise<string> {
      return sign({
        ...claims,
        jti: randomUUID(),
        events: { "http://schemas.openid.net/event/backchannel-logout": {} },
      });
    },
  };
}

export type FakeAuth0 = Awaited<ReturnType<typeof createFakeAuth0>>;
