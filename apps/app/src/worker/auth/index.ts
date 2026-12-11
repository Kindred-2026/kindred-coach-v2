import { CookieTransactionStore, ServerClient } from "@auth0/auth0-server-js";
import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { RECENT_SIGN_IN_SECONDS } from "../../shared/sign-in.ts";
import type { AppEnv, Bindings } from "../env.ts";
import { errorResponse } from "../errors.ts";
import { describeError, log } from "../log.ts";
import { cookieHandler, cookieNames } from "./cookies.ts";
import { AccountClosingError, PostgresSessionStore } from "./session-store.ts";

type Ctx = Context<AppEnv>;

interface AuthRuntime {
  key: string;
  client: ServerClient<Ctx>;
  store: PostgresSessionStore;
  sessionCookie: string;
}

export interface AuthOptions {
  /** Replaces the network for calls to Auth0. Tests use this; production leaves it unset. */
  fetch?: typeof fetch;
}

// Never contacted: only an origin to resolve paths against.
const PLACEHOLDER_ORIGIN = "https://app.invalid";

/**
 * Only same-site paths are allowed as a post-login destination, so the login
 * link cannot be used to bounce someone to another website.
 *
 * The value is parsed the way a browser would parse it, not pattern-matched:
 * browsers drop tabs and line breaks and read "\\" as "/", so "/<tab>/evil.example"
 * is really "//evil.example". What is returned is the parsed form, never the input.
 */
export function safeReturnPath(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/")) return "/";
  let url: URL;
  try {
    url = new URL(value, PLACEHOLDER_ORIGIN);
  } catch {
    return "/";
  }
  if (url.origin !== PLACEHOLDER_ORIGIN) return "/";
  if (url.pathname === "/auth" || url.pathname.startsWith("/auth/")) return "/";
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The SDK may wrap what the session store throws, so look one level down as well. */
function isAccountClosing(err: unknown): boolean {
  return (
    err instanceof AccountClosingError ||
    (err instanceof Error && err.cause instanceof AccountClosingError)
  );
}

export function createAuth(options: AuthOptions = {}) {
  let runtime: AuthRuntime | undefined;

  // Built on first use because configuration arrives with the request, then kept
  // for the life of the isolate. Rebuilt if the configuration changes.
  function getRuntime(env: Bindings): AuthRuntime {
    const key = [
      env.APP_BASE_URL,
      env.AUTH0_DOMAIN,
      env.AUTH0_CLIENT_ID,
      env.AUTH0_CLIENT_SECRET,
      env.SESSION_SECRET,
    ].join("\n");
    if (runtime?.key === key) return runtime;
    if (env.SESSION_SECRET.length < 32) {
      throw new Error("SESSION_SECRET must be at least 32 characters");
    }

    const names = cookieNames(env.APP_BASE_URL);
    const store = new PostgresSessionStore({ secret: env.SESSION_SECRET });
    const client = new ServerClient<Ctx>({
      domain: env.AUTH0_DOMAIN,
      clientId: env.AUTH0_CLIENT_ID,
      clientSecret: env.AUTH0_CLIENT_SECRET,
      authorizationParams: {
        redirect_uri: `${env.APP_BASE_URL}/auth/callback`,
        // No offline_access and no API audience: the app needs to know who signed in, nothing more.
        scope: "openid profile email",
      },
      transactionIdentifier: names.transaction,
      stateIdentifier: names.session,
      transactionStore: new CookieTransactionStore({ secret: env.SESSION_SECRET }, cookieHandler),
      stateStore: store,
      ...(options.fetch ? { customFetch: options.fetch } : {}),
    });
    runtime = { key, client, store, sessionCookie: names.session };
    return runtime;
  }

  /** Rejects the request with 401 unless it carries a live session; sets `c.var.user`. */
  const requireUser = createMiddleware<AppEnv>(async (c, next) => {
    const { store, sessionCookie } = getRuntime(c.env);
    const session = await store.currentUser(sessionCookie, c);
    if (!session) return errorResponse(c, 401, "unauthenticated", "Sign in to continue.");
    c.set("user", session.user);
    c.set("authenticatedAt", session.authenticatedAt);
    await next();
  });

  /**
   * For changes to how a person signs in. A session lasts up to 30 days, and whoever
   * holds one (a borrowed laptop, a copied cookie) must not be able to swap the
   * password or take the second step away. So these need a sign-in from the last few
   * minutes in which Auth0 checked the person again. Use after `requireUser`.
   */
  const requireRecentSignIn = createMiddleware<AppEnv>(async (c, next) => {
    const at = c.var.authenticatedAt;
    if (!at || Date.now() - at.getTime() > RECENT_SIGN_IN_SECONDS * 1000) {
      return errorResponse(c, 403, "sign_in_again", "Sign in again to change how you sign in.");
    }
    await next();
  });

  /**
   * Ends this browser's session and returns the address to send it to next: Auth0's
   * logout page, so the session there ends too, or the home page if Auth0 is down.
   */
  async function signOut(c: Ctx): Promise<string> {
    const { client, store, sessionCookie } = getRuntime(c.env);
    try {
      return (await client.logout({ returnTo: c.env.APP_BASE_URL }, c)).href;
    } catch (err) {
      // Auth0 could not be reached. Signing out of this app must still work.
      log.warn("auth.logout_degraded", { requestId: c.var.requestId, ...describeError(err) });
      await store.delete(sessionCookie, c);
      return `${c.env.APP_BASE_URL}/`;
    }
  }

  const routes = new Hono<AppEnv>()
    .get("/login", async (c) => {
      const { client } = getRuntime(c.env);
      const returnTo = safeReturnPath(c.req.query("return_to"));
      // `fresh=1`: have Auth0 check the person again even if it still remembers them,
      // and say when it did (`auth_time`). An ordinary sign-in asks for neither.
      const fresh = c.req.query("fresh") === "1";
      const url = await client.startInteractiveLogin(
        { appState: { returnTo }, ...(fresh ? { authorizationParams: { max_age: 0 } } : {}) },
        c,
      );
      return c.redirect(url.href);
    })
    .get("/callback", async (c) => {
      const { client } = getRuntime(c.env);
      // Rebuilt from the configured origin so it matches the redirect URI registered with Auth0.
      const here = new URL(c.req.url);
      const callbackUrl = new URL(`/auth/callback${here.search}`, c.env.APP_BASE_URL);
      try {
        const { appState } = await client.completeInteractiveLogin<{ returnTo?: unknown }>(
          callbackUrl,
          c,
        );
        return c.redirect(safeReturnPath(appState?.returnTo));
      } catch (err) {
        if (isAccountClosing(err)) return c.redirect("/?signin=closing");
        // Typical causes: the person cancelled, or reopened an old sign-in tab.
        log.warn("auth.callback_failed", { requestId: c.var.requestId, ...describeError(err) });
        return c.redirect("/?signin=failed");
      }
    })
    // The browser follows `redirectTo` itself, which also ends the session at Auth0.
    .post("/logout", async (c) => c.json({ redirectTo: await signOut(c) }))
    .post("/backchannel-logout", async (c) => {
      const { client } = getRuntime(c.env);
      const body = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
      const token = body.logout_token;
      if (typeof token !== "string" || token === "") {
        return errorResponse(c, 400, "invalid_request", "Missing logout_token.");
      }
      try {
        await client.handleBackchannelLogout(token, c);
      } catch (err) {
        log.warn("auth.backchannel_logout_rejected", {
          requestId: c.var.requestId,
          ...describeError(err),
        });
        return errorResponse(c, 400, "invalid_request", "Logout token was not accepted.");
      }
      return c.body(null, 204);
    });

  return { routes, requireUser, requireRecentSignIn, signOut };
}
