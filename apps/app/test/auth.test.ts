import { sessions, users } from "@kindred/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { safeReturnPath } from "../src/worker/auth/index.ts";
import { runScheduled } from "../src/worker/scheduled.ts";
import { AUTH0_DOMAIN } from "./fake-auth0.ts";
import { APP_ORIGIN, createHarness, type Harness } from "./harness.ts";

const ALEX = { sub: "auth0|alex", email: "alex@example.com", email_verified: true };
const SAM = { sub: "auth0|sam", email: "sam@example.com", email_verified: false };

let h: Harness;

beforeAll(async () => {
  h = await createHarness();
});
beforeEach(() => h.reset());
afterAll(() => h.close());

describe("signed-out requests", () => {
  it("answers the health check", async () => {
    const res = await h.browser().request("/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("the database health check passes only when the database answers", async () => {
    const up = await h.browser().request("/api/health/db");
    expect(up.status).toBe(200);
    expect(await up.json()).toEqual({ ok: true, version: null });

    // Deployed, it names the version that answered, for the deploy pipeline to compare.
    const deployed = { ...h.env, VERSION: { id: "3f1c0f5e-version" } };
    const named = await h.app.request(`${APP_ORIGIN}/api/health/db`, {}, deployed);
    expect(await named.json()).toEqual({ ok: true, version: "3f1c0f5e-version" });

    const unreachable = {
      ...h.env,
      HYPERDRIVE: { connectionString: "postgres://x:x@127.0.0.1:1/x" },
    };
    const down = await h.app.request(`${APP_ORIGIN}/api/health/db`, {}, unreachable);
    expect(down.status).toBe(500);
    expect(await down.json()).toEqual({
      error: { code: "internal_error", message: "Something went wrong on our side." },
    });
  });

  it("returns 401 for the profile, without opening a database connection", async () => {
    const unreachable = {
      ...h.env,
      HYPERDRIVE: { connectionString: "postgres://x:x@127.0.0.1:1/x" },
    };
    const res = await h.app.request(`${APP_ORIGIN}/api/me`, {}, unreachable);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: { code: "unauthenticated", message: "Sign in to continue." },
    });
  });

  it("never lets a browser or cache store a response", async () => {
    const res = await h.browser().request("/api/health");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-request-id")).toBeTruthy();
  });

  it("returns the standard error shape for unknown API paths", async () => {
    const res = await h.browser().request("/api/nope");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "not_found", message: "Not found." } });
  });
});

describe("sign-in", () => {
  it("sends the browser to Auth0 with PKCE and no client secret in the URL", async () => {
    const browser = h.browser();
    const res = await browser.request("/auth/login");
    expect(res.status).toBe(302);
    const url = new URL(res.headers.get("location") ?? "");
    expect(url.host).toBe(AUTH0_DOMAIN);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toBe(`${APP_ORIGIN}/auth/callback`);
    expect(url.searchParams.get("scope")).toBe("openid profile email");
    expect(url.href).not.toContain("test-client-secret");
  });

  it("creates the user and a session, and the profile then loads", async () => {
    const browser = h.browser();
    const { callback } = await h.signIn(browser, ALEX);
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe("/");

    const res = await browser.request("/api/me");
    expect(res.status).toBe(200);
    const { user } = (await res.json()) as { user: Record<string, unknown> };
    expect(user).toMatchObject({
      email: "alex@example.com",
      emailVerified: true,
      displayName: null,
      timezone: null,
      region: null,
      onboarded: false,
    });
    expect(Object.keys(user).sort()).toEqual(
      ["displayName", "email", "emailVerified", "id", "onboarded", "region", "timezone"].sort(),
    );
  });

  it("sets a cookie scripts cannot read, that only this exact site receives over HTTPS", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    const sessionCookie = browser.lastSetCookies.find((c) => c.startsWith("__Host-kc_session="));
    expect(sessionCookie).toBeDefined();
    const attributes = (sessionCookie ?? "").toLowerCase();
    expect(attributes).toContain("httponly");
    expect(attributes).toContain("secure");
    expect(attributes).toContain("samesite=lax");
    expect(attributes).toContain("path=/");
    expect(attributes).not.toContain("domain=");
    // The one-time sign-in cookie is cleared once it has been used.
    expect(browser.cookies.has("__Host-kc_auth_tx")).toBe(false);
  });

  it("stores no Auth0 token, in the cookie or the database", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    const [row] = await h.db.select().from(sessions);
    expect(row).toBeDefined();
    const stored = JSON.stringify(row);
    expect(stored).not.toMatch(/at-[0-9a-f-]{36}/);
    expect(stored).not.toMatch(/eyJ[A-Za-z0-9_-]+\.eyJ/);
    // The cookie is opaque: it does not contain the session id in readable form.
    expect(browser.cookies.get("__Host-kc_session")).not.toContain(row?.id ?? "missing");
  });

  it("keeps only the email from the profile Auth0 sends", async () => {
    const browser = h.browser();
    await h.signIn(browser, {
      ...ALEX,
      name: "Alex Example-Surname",
      picture: "https://photos.example/alex.png",
    });
    const stored = JSON.stringify([
      await h.db.select().from(sessions),
      await h.db.select().from(users),
    ]);
    expect(stored).toContain("alex@example.com");
    expect(stored).not.toContain("Example-Surname");
    expect(stored).not.toContain("photos.example");
  });

  it("drops a normalised return path that leads back into sign-in", async () => {
    const browser = h.browser();
    const { callback } = await h.signIn(browser, ALEX, "/./auth/login");
    expect(callback.headers.get("location")).toBe("/");
  });

  it("returns to the page the person was on", async () => {
    const browser = h.browser();
    const { callback } = await h.signIn(browser, ALEX, "/settings?tab=profile");
    expect(callback.headers.get("location")).toBe("/settings?tab=profile");
  });

  it("refuses to redirect to another website after sign-in", async () => {
    for (const target of [
      "https://evil.example/",
      "//evil.example",
      "/\\evil.example",
      // Browsers drop tabs and line breaks from an address, which would turn these into //evil.example.
      "/\t/evil.example",
      "/\n/evil.example",
    ]) {
      const browser = h.browser();
      const { callback } = await h.signIn(browser, ALEX, target);
      expect(callback.headers.get("location")).toBe("/");
    }
  });

  it("keeps one user row across repeat sign-ins and refreshes the email", async () => {
    await h.signIn(h.browser(), ALEX);
    await h.signIn(h.browser(), { ...ALEX, email: "alex.new@example.com" });
    const rows = await h.db.select().from(users);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.email).toBe("alex.new@example.com");
  });

  it("issues a new session id when a signed-in browser signs in again", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    const [first] = await h.db.select().from(sessions);
    await h.signIn(browser, ALEX);
    const after = await h.db.select().from(sessions);
    expect(after).toHaveLength(1);
    expect(after[0]?.id).not.toBe(first?.id);
  });

  it("rejects a callback that does not belong to a sign-in this browser started", async () => {
    const victim = h.browser();
    const attacker = h.browser();
    const start = await attacker.request("/auth/login");
    const { query } = h.auth0.approve(start.headers.get("location") ?? "", SAM);
    // The victim's browser is tricked into opening the attacker's callback link.
    const res = await victim.request(`/auth/callback?${query}`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/?signin=failed");
    expect((await victim.request("/api/me")).status).toBe(401);
    expect(await h.db.select().from(sessions)).toHaveLength(0);
  });

  it("rejects a callback whose state was tampered with", async () => {
    const browser = h.browser();
    const start = await browser.request("/auth/login");
    const { query } = h.auth0.approve(start.headers.get("location") ?? "", ALEX);
    const tampered = new URLSearchParams(query);
    tampered.set("state", "forged");
    const res = await browser.request(`/auth/callback?${tampered}`);
    expect(res.headers.get("location")).toBe("/?signin=failed");
    expect(await h.db.select().from(sessions)).toHaveLength(0);
  });

  it("rejects a forged session cookie", async () => {
    const browser = h.browser();
    browser.cookies.set("__Host-kc_session", "not-a-real-cookie");
    expect((await browser.request("/api/me")).status).toBe(401);
  });
});

describe("session lifetime", () => {
  it("ends at the absolute limit", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    await h.db.update(sessions).set({ expiresAt: sql`now() - interval '1 second'` });
    expect((await browser.request("/api/me")).status).toBe(401);
  });

  it("ends after a week without use", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    await h.db.update(sessions).set({ lastSeenAt: sql`now() - interval '8 days'` });
    expect((await browser.request("/api/me")).status).toBe(401);
  });

  it("stays alive while in use, recording activity at most every few minutes", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    await h.db.update(sessions).set({ lastSeenAt: sql`now() - interval '6 days'` });
    expect((await browser.request("/api/me")).status).toBe(200);
    const [touched] = await h.db.select().from(sessions);
    expect(Date.now() - (touched?.lastSeenAt.getTime() ?? 0)).toBeLessThan(60_000);

    await h.db.update(sessions).set({ lastSeenAt: sql`now() - interval '1 minute'` });
    await browser.request("/api/me");
    const [untouched] = await h.db.select().from(sessions);
    expect(Date.now() - (untouched?.lastSeenAt.getTime() ?? 0)).toBeGreaterThan(50_000);
  });

  it("ends immediately when the session row is deleted on the server", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    await h.db.delete(sessions);
    expect((await browser.request("/api/me")).status).toBe(401);
  });

  it("removes a user's sessions when the user is deleted", async () => {
    await h.signIn(h.browser(), ALEX);
    await h.db.delete(users);
    expect(await h.db.select().from(sessions)).toHaveLength(0);
  });

  it("the hourly job purges dead sessions and leaves live ones", async () => {
    const alex = h.browser();
    const sam = h.browser();
    await h.signIn(alex, ALEX);
    await h.signIn(sam, SAM);
    const [samUser] = await h.db.select().from(users).where(eq(users.auth0Sub, SAM.sub));
    await h.db
      .update(sessions)
      .set({ expiresAt: sql`now() - interval '1 hour'` })
      .where(eq(sessions.userId, samUser?.id ?? ""));
    await runScheduled(h.env);
    expect(await h.db.select().from(sessions)).toHaveLength(1);
    expect((await alex.request("/api/me")).status).toBe(200);
  });
});

describe("sign-out", () => {
  it("deletes the session and hands back the Auth0 logout address", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    const stolenCookie = browser.cookies.get("__Host-kc_session") ?? "";

    const res = await browser.send("POST", "/auth/logout");
    expect(res.status).toBe(200);
    const { redirectTo } = (await res.json()) as { redirectTo: string };
    const url = new URL(redirectTo);
    expect(url.host).toBe(AUTH0_DOMAIN);
    expect(url.searchParams.get("post_logout_redirect_uri")).toBe(APP_ORIGIN);

    expect(browser.cookies.has("__Host-kc_session")).toBe(false);
    expect(await h.db.select().from(sessions)).toHaveLength(0);

    // A copy of the old cookie is useless after sign-out.
    const replay = h.browser();
    replay.cookies.set("__Host-kc_session", stolenCookie);
    expect((await replay.request("/api/me")).status).toBe(401);
  });

  it("cannot be triggered by another website", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    const res = await browser.request("/auth/logout", {
      method: "POST",
      headers: { origin: "https://evil.example" },
    });
    expect(res.status).toBe(403);
    expect((await browser.request("/api/me")).status).toBe(200);
  });

  it("ends the matching session when Auth0 reports a logout", async () => {
    const alex = h.browser();
    const sam = h.browser();
    const { sid } = await h.signIn(alex, ALEX);
    await h.signIn(sam, SAM);

    const res = await h.browser().request("/auth/backchannel-logout", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ logout_token: await h.auth0.logoutToken({ sid }) }),
    });
    expect(res.status).toBe(204);
    expect((await alex.request("/api/me")).status).toBe(401);
    expect((await sam.request("/api/me")).status).toBe(200);
  });

  it("ends every session of a user when Auth0 reports a logout by user id", async () => {
    const phone = h.browser();
    const laptop = h.browser();
    await h.signIn(phone, ALEX);
    await h.signIn(laptop, ALEX);
    const someoneElse = h.browser();
    await h.signIn(someoneElse, SAM);
    const res = await h.browser().request("/auth/backchannel-logout", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ logout_token: await h.auth0.logoutToken({ sub: ALEX.sub }) }),
    });
    expect(res.status).toBe(204);
    expect((await phone.request("/api/me")).status).toBe(401);
    expect((await laptop.request("/api/me")).status).toBe(401);
    // Nobody else is signed out.
    expect((await someoneElse.request("/api/me")).status).toBe(200);
  });

  it("ignores a logout report that Auth0 did not sign", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    for (const token of ["garbage", "", "eyJhbGciOiJub25lIn0.eyJzdWIiOiJhdXRoMHxhbGV4In0."]) {
      const res = await h.browser().request("/auth/backchannel-logout", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ logout_token: token }),
      });
      expect(res.status).toBe(400);
    }
    expect((await browser.request("/api/me")).status).toBe(200);
  });
});

describe("when Auth0 is unreachable", () => {
  // The Auth0 SDK remembers a tenant's settings for a few minutes, so an outage is
  // simulated with a tenant address it has never contacted.
  const DOWN = { auth0Domain: "down.auth.test" };

  it("still signs the person out of this app", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    const offline = await createHarness(DOWN);
    offline.auth0.network.down = true;
    try {
      const res = await offline.app.request(
        `${APP_ORIGIN}/auth/logout`,
        {
          method: "POST",
          headers: {
            origin: APP_ORIGIN,
            cookie: `__Host-kc_session=${browser.cookies.get("__Host-kc_session")}`,
          },
        },
        offline.env,
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ redirectTo: `${APP_ORIGIN}/` });
      expect(res.headers.getSetCookie().join(";")).toMatch(/__Host-kc_session=;.*Max-Age=0/i);
      expect(await h.db.select().from(sessions)).toHaveLength(0);
    } finally {
      await offline.close();
    }
  });

  it("keeps existing sessions working, because requests never call Auth0", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    const before = h.auth0.requests.length;
    h.auth0.network.down = true;
    try {
      expect((await browser.request("/api/me")).status).toBe(200);
      expect(h.auth0.requests.length).toBe(before);
    } finally {
      h.auth0.network.down = false;
    }
  });

  it("fails sign-in with the standard error, not a stack trace", async () => {
    const offline = await createHarness(DOWN);
    offline.auth0.network.down = true;
    try {
      const res = await offline.browser().request("/auth/login");
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({
        error: { code: "internal_error", message: "Something went wrong on our side." },
      });
    } finally {
      await offline.close();
    }
  });
});

describe("profile updates", () => {
  it("saves the time zone and display name", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    await h.agree(browser);
    const res = await browser.send("PATCH", "/api/me", {
      timezone: "America/Edmonton",
      displayName: "  Alex  ",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      user: { timezone: "America/Edmonton", displayName: "Alex" },
    });
  });

  it("rejects invalid input with the standard error shape", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    await h.agree(browser);
    for (const body of [
      { timezone: "Mars/Olympus" },
      { displayName: "" },
      { displayName: "two\nlines" },
      { displayName: "nul\u0000l" },
      {},
      { timezone: 5 },
    ]) {
      const res = await browser.send("PATCH", "/api/me", body);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: "invalid_request" } });
    }
  });

  it("is blocked when the request comes from another website or carries no origin", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    await h.agree(browser);
    const body = JSON.stringify({ displayName: "Hacked" });
    const attempts: Record<string, string>[] = [
      { "content-type": "application/json" },
      { "content-type": "application/json", origin: "https://evil.example" },
      { "content-type": "application/json", origin: "https://app.test.evil.example" },
      { "content-type": "application/json", origin: APP_ORIGIN, "sec-fetch-site": "cross-site" },
      { "content-type": "text/plain", origin: "null" },
    ];
    for (const headers of attempts) {
      const res = await browser.request("/api/me", { method: "PATCH", headers, body });
      expect(res.status).toBe(403);
    }
    const [row] = await h.db.select().from(users);
    expect(row?.displayName).toBeNull();
  });

  it("only ever changes the signed-in user's own row", async () => {
    const alex = h.browser();
    const sam = h.browser();
    await h.signIn(alex, ALEX);
    await h.signIn(sam, SAM);
    await h.agree(alex);
    await h.agree(sam);
    const [alexRow] = await h.db.select().from(users).where(eq(users.auth0Sub, ALEX.sub));
    // Extra fields that try to name another user are ignored.
    await sam.send("PATCH", "/api/me", {
      displayName: "Sam",
      id: alexRow?.id,
      userId: alexRow?.id,
    });
    const rows = await h.db.select().from(users);
    expect(rows.find((r) => r.auth0Sub === ALEX.sub)?.displayName).toBeNull();
    expect(rows.find((r) => r.auth0Sub === SAM.sub)?.displayName).toBe("Sam");
  });

  it("is refused until the person has agreed to the terms, and saves nothing", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    const res = await browser.send("PATCH", "/api/me", { displayName: "Alex" });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      "agreement_required",
    );
    const [row] = await h.db.select().from(users);
    expect(row?.displayName).toBeNull();
  });

  it("requires a session", async () => {
    const res = await h.browser().send("PATCH", "/api/me", { displayName: "Nobody" });
    expect(res.status).toBe(401);
  });
});

describe("safeReturnPath", () => {
  it("allows only paths on this site", () => {
    expect(safeReturnPath("/chat")).toBe("/chat");
    expect(safeReturnPath("/a?b=c#d")).toBe("/a?b=c#d");
    for (const bad of [
      undefined,
      5,
      "",
      "chat",
      "https://x.example",
      "//x.example",
      "/\\x",
      "/\t/x.example",
      "/\r/x.example",
      "/auth",
      "/auth/login",
      "/./auth/login",
    ]) {
      expect(safeReturnPath(bad)).toBe("/");
    }
  });
});
