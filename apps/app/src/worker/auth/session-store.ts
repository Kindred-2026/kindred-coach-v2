import { AbstractStateStore, type LogoutTokenClaims, type StateData } from "@auth0/auth0-server-js";
import { accountDeletions, sessions, type User, users } from "@kindred/db";
import { and, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { Context } from "hono";
import type { AppEnv } from "../env.ts";
import { cookieHandler } from "./cookies.ts";

type Ctx = Context<AppEnv>;

/** A session ends this long after sign-in, however active it has been. */
export const SESSION_ABSOLUTE_SECONDS = 30 * 24 * 60 * 60;
/** A session ends after this long without a request. */
export const SESSION_IDLE_SECONDS = 7 * 24 * 60 * 60;
/** `last_seen_at` is refreshed at most this often, to keep reads from becoming writes. */
const TOUCH_AFTER_SECONDS = 5 * 60;

/** Thrown when someone signs in while their earlier account is still being deleted. */
export class AccountClosingError extends Error {
  constructor() {
    super("Account deletion in progress");
    this.name = "AccountClosingError";
  }
}

function newSessionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The `auth_time` of the sign-in that just finished, in seconds, or null.
 *
 * When this browser was already signed in as the same person, the SDK hands over the
 * claims of the earlier session (ours hold only the subject) rather than the new ones.
 * The new ID token is always there, though, and the SDK has checked its signature,
 * issuer, audience and nonce before calling the store, so it is read directly.
 */
function authTimeOf(state: StateData, sub: string): number | null {
  if (typeof state.user?.auth_time === "number") return state.user.auth_time;
  const payload = state.idToken?.split(".")[1];
  if (!payload) return null;
  try {
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(
      new TextDecoder().decode(Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0))),
    ) as {
      sub?: unknown;
      auth_time?: unknown;
    };
    return claims.sub === sub && typeof claims.auth_time === "number" ? claims.auth_time : null;
  } catch {
    return null;
  }
}

function requireContext(c: Ctx | undefined): Ctx {
  if (!c) throw new Error("Session access needs the request context");
  return c;
}

const liveSession = () =>
  and(
    gt(sessions.expiresAt, sql`now()`),
    gt(sessions.lastSeenAt, sql`now() - make_interval(secs => ${SESSION_IDLE_SECONDS})`),
  );

export const expiredSession = () =>
  or(
    lt(sessions.expiresAt, sql`now()`),
    lt(sessions.lastSeenAt, sql`now() - make_interval(secs => ${SESSION_IDLE_SECONDS})`),
  );

/**
 * Keeps sessions in Postgres. The cookie holds only an encrypted session id, so
 * a session can be ended from the server. No Auth0 token is kept anywhere, and of the
 * profile Auth0 sends only the email address and its verified flag are saved.
 *
 * The Auth0 SDK calls `set` at the end of a successful sign-in; that is also where
 * the person's `users` row is created or refreshed.
 */
export class PostgresSessionStore extends AbstractStateStore<Ctx> {
  async set(
    identifier: string,
    state: StateData,
    _removeIfExists?: boolean,
    options?: Ctx,
  ): Promise<void> {
    const c = requireContext(options);
    const claims = state.user;
    if (!claims?.sub) throw new Error("Sign-in finished without a subject claim");
    const sub = claims.sub;

    const previousId = await this.#readSessionId(identifier, c);
    const id = newSessionId();
    const expiresAt = new Date((state.internal.createdAt + SESSION_ABSOLUTE_SECONDS) * 1000);
    const email = typeof claims.email === "string" ? claims.email : null;
    const emailVerified = claims.email_verified === true;
    // When Auth0 last checked the person, if it said. It always says when the sign-in
    // asked for a fresh check (see `fresh` in auth/index.ts). A time in the future is
    // not believed.
    const authTime = authTimeOf(state, sub);
    const authenticatedAt =
      authTime !== null && authTime * 1000 <= Date.now() + 60_000
        ? new Date(authTime * 1000)
        : null;

    const db = await c.var.db();
    await db.transaction(async (tx) => {
      // A fresh id on every sign-in: a session id known before login is never reused after it.
      if (previousId) await tx.delete(sessions).where(eq(sessions.id, previousId));
      // Signing in now would create a fresh account that the unfinished deletion
      // would then lock out of Auth0. Make them wait until it has finished.
      const [closing] = await tx
        .select({ id: accountDeletions.id })
        .from(accountDeletions)
        .where(and(eq(accountDeletions.auth0Sub, sub), isNull(accountDeletions.completedAt)))
        .limit(1);
      if (closing) throw new AccountClosingError();
      const [user] = await tx
        .insert(users)
        .values({ auth0Sub: sub, email, emailVerified })
        .onConflictDoUpdate({
          target: users.auth0Sub,
          set: { email, emailVerified, updatedAt: sql`now()` },
        })
        .returning({ id: users.id });
      if (!user) throw new Error("User upsert returned no row");
      await tx.insert(sessions).values({
        id,
        userId: user.id,
        auth0Sid: state.internal.sid,
        authenticatedAt,
        expiresAt,
      });
    });

    const expiresAtSeconds = Math.floor(expiresAt.getTime() / 1000);
    const maxAge = Math.max(expiresAtSeconds - Math.floor(Date.now() / 1000), 0);
    const cookie = await this.encrypt(identifier, { id } as unknown as StateData, expiresAtSeconds);
    cookieHandler.setCookie(identifier, cookie, { maxAge }, c);
  }

  async get(identifier: string, options?: Ctx): Promise<StateData | undefined> {
    const c = requireContext(options);
    const id = await this.#readSessionId(identifier, c);
    if (!id) return undefined;
    const db = await c.var.db();
    const [row] = await db
      .select({
        sub: users.auth0Sub,
        auth0Sid: sessions.auth0Sid,
        createdAt: sessions.createdAt,
      })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.id, id), liveSession()));
    if (!row) {
      cookieHandler.deleteCookie(identifier, c);
      return undefined;
    }
    return {
      // Only the subject: the name, picture and other profile claims Auth0 sends are not kept.
      user: { sub: row.sub },
      idToken: undefined,
      refreshToken: undefined,
      tokenSets: [],
      internal: {
        sid: row.auth0Sid ?? "",
        createdAt: Math.floor(row.createdAt.getTime() / 1000),
      },
    };
  }

  async delete(identifier: string, options?: Ctx): Promise<void> {
    const c = requireContext(options);
    const id = await this.#readSessionId(identifier, c);
    if (id) {
      const db = await c.var.db();
      await db.delete(sessions).where(eq(sessions.id, id));
    }
    cookieHandler.deleteCookie(identifier, c);
  }

  /** Auth0 calls our back-channel logout endpoint when a session ends on its side. */
  async deleteByLogoutToken(claims: LogoutTokenClaims, options?: Ctx): Promise<void> {
    const c = requireContext(options);
    const db = await c.var.db();
    if (claims.sid) {
      await db.delete(sessions).where(eq(sessions.auth0Sid, claims.sid));
    } else if (claims.sub) {
      const owner = db.select({ id: users.id }).from(users).where(eq(users.auth0Sub, claims.sub));
      await db.delete(sessions).where(inArray(sessions.userId, owner));
    }
  }

  /**
   * The signed-in user for this request, or null. One query; no call to Auth0.
   * A request with no session cookie never touches the database.
   *
   * `authenticatedAt` is when they last proved who they are to Auth0, or null if
   * Auth0 did not say. It is not when this session began.
   */
  async currentUser(
    identifier: string,
    c: Ctx,
  ): Promise<{ user: User; authenticatedAt: Date | null } | null> {
    const id = await this.#readSessionId(identifier, c);
    if (!id) return null;
    const db = await c.var.db();
    const [row] = await db
      .select({
        user: users,
        lastSeenAt: sessions.lastSeenAt,
        authenticatedAt: sessions.authenticatedAt,
      })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.id, id), liveSession()));
    if (!row) return null;
    if (Date.now() - row.lastSeenAt.getTime() > TOUCH_AFTER_SECONDS * 1000) {
      await db.update(sessions).set({ lastSeenAt: sql`now()` }).where(eq(sessions.id, id));
    }
    return { user: row.user, authenticatedAt: row.authenticatedAt };
  }

  async #readSessionId(identifier: string, c: Ctx): Promise<string | undefined> {
    const cookie = cookieHandler.getCookie(identifier, c);
    if (!cookie) return undefined;
    const payload = (await this.decrypt(identifier, cookie)) as { id?: unknown } | undefined;
    return typeof payload?.id === "string" ? payload.id : undefined;
  }
}
