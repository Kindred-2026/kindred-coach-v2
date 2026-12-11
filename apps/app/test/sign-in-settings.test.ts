import { sessions } from "@kindred/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SignInSettings } from "../src/shared/sign-in.ts";
import { isUsername } from "../src/shared/sign-in.ts";
import { AUTH0_DOMAIN } from "./fake-auth0.ts";
import { APP_ORIGIN, type Browser, createHarness, type Harness } from "./harness.ts";

/*
 * "How you sign in" on the Account page: a person's username, password, passkeys and
 * second step, all held by Auth0.
 *
 * What must never go wrong here: someone who only holds a session (a borrowed laptop,
 * a copied cookie) changing how the account's owner signs in; one person's request
 * touching another person's login; and someone being left with fewer than two ways of
 * passing the second step.
 */

const ALEX = { sub: "auth0|alex", email: "alex@example.com", email_verified: true };
const SAM = { sub: "auth0|sam", email: "sam@example.com", email_verified: true };
const GOOGLE = { sub: "google-oauth2|1234", email: "g@example.com", email_verified: true };

const APP = { id: "totp|1", type: "totp", created_at: "2026-11-01T10:00:00.000Z" };
const KEY = { id: "webauthn-roaming|1", type: "webauthn-roaming", name: "YubiKey" };
const PASSKEY = { id: "passkey|1", type: "passkey", name: "Alex's phone" };

let h: Harness;

beforeAll(async () => {
  h = await createHarness();
});
beforeEach(async () => {
  await h.reset();
  // The stand-in keeps every request it has ever had; each test looks at its own.
  h.auth0.requests.length = 0;
});
afterAll(() => h.close());

/** Signs in the way the "Sign in again" link does: Auth0 checks the person afresh. */
async function signInAgain(browser: Browser, identity: typeof ALEX) {
  const start = await browser.request("/auth/login?fresh=1&return_to=%2Faccount");
  const authorizeUrl = start.headers.get("location") ?? "";
  const { query } = h.auth0.approve(authorizeUrl, identity);
  const callback = await browser.request(`/auth/callback?${query}`);
  return { authorizeUrl, callback };
}

async function settings(browser: Browser): Promise<SignInSettings> {
  const res = await browser.request("/api/account/sign-in");
  expect(res.status).toBe(200);
  return ((await res.json()) as { signIn: SignInSettings }).signIn;
}

async function errorCode(res: Response): Promise<string> {
  return ((await res.json()) as { error: { code: string } }).error.code;
}

/** The calls the app made to Auth0's management API, without the token requests. */
function managementCalls(): string[] {
  return h.auth0.requests.filter((r) => r.includes("/api/v2/"));
}

describe("looking at how you sign in", () => {
  it("lists the username, the passkeys and the ways of passing the second step", async () => {
    h.auth0.login(ALEX.sub).username = "alex_r";
    h.auth0.login(ALEX.sub).methods = [PASSKEY, APP, KEY];
    const browser = h.browser();
    await h.signIn(browser, ALEX);

    expect(await settings(browser)).toEqual({
      managedHere: true,
      username: "alex_r",
      passkeys: [{ id: "passkey|1", name: "Alex's phone", addedAt: null }],
      secondSteps: [
        { id: "totp|1", kind: "app", name: null, addedAt: "2026-11-01T10:00:00.000Z" },
        { id: "webauthn-roaming|1", kind: "key", name: "YubiKey", addedAt: null },
        // Comes with a confirmed address; Auth0 does not list it and it has no id.
        { id: null, kind: "email", name: null, addedAt: null },
      ],
    });
  });

  it("offers no code by email to an address that was never confirmed", async () => {
    const browser = h.browser();
    await h.signIn(browser, { ...ALEX, email_verified: false });
    expect((await settings(browser)).secondSteps).toEqual([]);
  });

  it("leaves out a method that was started and never finished, and kinds it does not know", async () => {
    h.auth0.login(ALEX.sub).methods = [
      { ...APP, confirmed: false },
      { id: "phone|1", type: "phone" },
    ];
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    expect((await settings(browser)).secondSteps).toEqual([
      { id: null, kind: "email", name: null, addedAt: null },
    ]);
  });

  it("shows only the signed-in person's own login", async () => {
    h.auth0.login(ALEX.sub).methods = [PASSKEY];
    h.auth0.login(SAM.sub).username = "sam";
    const browser = h.browser();
    await h.signIn(browser, SAM);
    expect(await settings(browser)).toMatchObject({ username: "sam", passkeys: [] });
    expect(managementCalls().every((call) => call.includes(encodeURIComponent(SAM.sub)))).toBe(
      true,
    );
  });

  it("says a login held by another company is changed there, and asks Auth0 nothing", async () => {
    const browser = h.browser();
    await h.signIn(browser, GOOGLE);
    expect(await settings(browser)).toEqual({
      managedHere: false,
      username: null,
      passkeys: [],
      secondSteps: [],
    });
    expect(managementCalls()).toEqual([]);
  });

  it("requires a session", async () => {
    const res = await h.browser().request("/api/account/sign-in");
    expect(res.status).toBe(401);
    expect(managementCalls()).toEqual([]);
  });

  it("asks Auth0 for one management token, not one per visit", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    const before = h.auth0.requests.filter((r) => r === "POST /oauth/token").length;
    await settings(browser);
    await settings(browser);
    await settings(browser);
    const after = h.auth0.requests.filter((r) => r === "POST /oauth/token").length;
    expect(after - before).toBe(1);
  });

  it("says so when Auth0 cannot be reached, without a stack trace", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    h.auth0.network.down = true;
    const res = await browser.request("/api/account/sign-in");
    expect(res.status).toBe(502);
    expect(await errorCode(res)).toBe("sign_in_unavailable");
  });

  it("says so when the app has not been given the permissions in Auth0", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    h.auth0.management.authorised = false;
    const res = await browser.request("/api/account/sign-in");
    expect(res.status).toBe(502);
    expect(await errorCode(res)).toBe("sign_in_unavailable");
  });
});

describe("changing how you sign in needs a sign-in from the last few minutes", () => {
  const CHANGES: [string, string, unknown?][] = [
    ["PUT", "/api/account/sign-in/username", { username: "alex_r" }],
    ["POST", "/api/account/sign-in/password"],
    ["POST", "/api/account/sign-in/second-step"],
    ["DELETE", `/api/account/sign-in/methods/${encodeURIComponent(PASSKEY.id)}`],
  ];

  it("refuses every change after an ordinary sign-in, and sends Auth0 nothing", async () => {
    h.auth0.login(ALEX.sub).methods = [PASSKEY];
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    for (const [method, path, body] of CHANGES) {
      const res = await browser.send(method, path, body);
      expect(res.status).toBe(403);
      expect(await errorCode(res)).toBe("sign_in_again");
    }
    expect(managementCalls()).toEqual([]);
    expect(h.auth0.tickets).toEqual([]);
    expect(h.auth0.login(ALEX.sub)).toEqual({ methods: [PASSKEY] });
  });

  it("asks Auth0 to check the person again, and only for that kind of sign-in", async () => {
    const browser = h.browser();
    const ordinary = await h.signIn(browser, ALEX);
    expect(new URL(ordinary.authorizeUrl).searchParams.has("max_age")).toBe(false);

    const again = await signInAgain(browser, ALEX);
    expect(new URL(again.authorizeUrl).searchParams.get("max_age")).toBe("0");
    expect(again.callback.headers.get("location")).toBe("/account");
  });

  it("allows the changes once the person has signed in again", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    await signInAgain(browser, ALEX);
    const res = await browser.send("PUT", "/api/account/sign-in/username", { username: "alex_r" });
    expect(res.status).toBe(200);
    expect(h.auth0.login(ALEX.sub).username).toBe("alex_r");
  });

  it("stops allowing them ten minutes after that sign-in", async () => {
    const browser = h.browser();
    await signInAgain(browser, ALEX);
    await h.db.update(sessions).set({ authenticatedAt: sql`now() - interval '9 minutes'` });
    expect((await browser.send("POST", "/api/account/sign-in/second-step")).status).toBe(200);

    await h.db.update(sessions).set({ authenticatedAt: sql`now() - interval '11 minutes'` });
    const res = await browser.send("POST", "/api/account/sign-in/second-step");
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe("sign_in_again");
  });

  it("does not count a check Auth0 dates in the future", async () => {
    const browser = h.browser();
    const start = await browser.request("/auth/login");
    const { query } = h.auth0.approve(start.headers.get("location") ?? "", {
      ...ALEX,
      auth_time: Math.floor(Date.now() / 1000) + 3600,
    });
    await browser.request(`/auth/callback?${query}`);
    const [session] = await h.db.select().from(sessions);
    expect(session?.authenticatedAt).toBeNull();
    expect((await browser.send("POST", "/api/account/sign-in/password")).status).toBe(403);
  });

  it("cannot be triggered by another website", async () => {
    const browser = h.browser();
    await signInAgain(browser, ALEX);
    const res = await browser.request("/api/account/sign-in/password", {
      method: "POST",
      headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site" },
    });
    expect(res.status).toBe(403);
    expect(h.auth0.tickets).toEqual([]);
  });

  it("refuses a login held by another company even after a fresh sign-in", async () => {
    const browser = h.browser();
    await signInAgain(browser, GOOGLE);
    for (const [method, path, body] of CHANGES) {
      const res = await browser.send(method, path, body);
      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe("not_managed_here");
    }
    expect(managementCalls()).toEqual([]);
  });
});

describe("choosing a username", () => {
  it("saves it at Auth0, in the connection the login lives in", async () => {
    const browser = h.browser();
    await signInAgain(browser, ALEX);
    const res = await browser.send("PUT", "/api/account/sign-in/username", {
      username: "Alex.R-1",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ username: "Alex.R-1" });
    expect((await settings(browser)).username).toBe("Alex.R-1");
  });

  it("says a name someone else has cannot be used, without saying whose it is", async () => {
    h.auth0.login(SAM.sub).username = "taken";
    const browser = h.browser();
    await signInAgain(browser, ALEX);
    const res = await browser.send("PUT", "/api/account/sign-in/username", { username: "Taken" });
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe("username_unavailable");
    expect(h.auth0.login(ALEX.sub).username).toBeUndefined();
    expect(h.auth0.login(SAM.sub).username).toBe("taken");
  });

  it("refuses names that could be mistaken for an email address or a phone number", async () => {
    const browser = h.browser();
    await signInAgain(browser, ALEX);
    const refused = ["", "ab", "a".repeat(31), "alex@example.com", "4165550100", "+14165550100"];
    for (const username of [...refused, "has space", "tab\there", 42, null]) {
      const res = await browser.send("PUT", "/api/account/sign-in/username", { username });
      expect(res.status).toBe(400);
    }
    expect(managementCalls()).toEqual([]);
    expect(refused.some(isUsername)).toBe(false);
    expect(["abc", "a.b-c_d", "user2026", "A".repeat(30)].every(isUsername)).toBe(true);
  });
});

describe("changing the password", () => {
  it("hands back Auth0's own page, good once, that returns to the Account page", async () => {
    const browser = h.browser();
    await signInAgain(browser, ALEX);
    const res = await browser.send("POST", "/api/account/sign-in/password");
    expect(res.status).toBe(200);
    const { redirectTo } = (await res.json()) as { redirectTo: string };
    expect(new URL(redirectTo).host).toBe(AUTH0_DOMAIN);
    expect(h.auth0.tickets).toEqual([
      { kind: "password", sub: ALEX.sub, resultUrl: `${APP_ORIGIN}/account` },
    ]);
  });

  it("never sends the browser to an address that is not the Auth0 tenant", async () => {
    const browser = h.browser();
    await signInAgain(browser, ALEX);
    h.auth0.ticketHost.override = "evil.example";
    for (const path of ["/api/account/sign-in/password", "/api/account/sign-in/second-step"]) {
      const res = await browser.send("POST", path);
      expect(res.status).toBe(502);
      expect(JSON.stringify(await res.json())).not.toContain("evil.example");
    }
  });
});

describe("the second step", () => {
  it("hands back Auth0's own page for adding an app or a security key", async () => {
    h.auth0.login(ALEX.sub).methods = [APP];
    const browser = h.browser();
    await signInAgain(browser, ALEX);
    const res = await browser.send("POST", "/api/account/sign-in/second-step");
    expect(res.status).toBe(200);
    const { redirectTo } = (await res.json()) as { redirectTo: string };
    expect(new URL(redirectTo).host).toBe(AUTH0_DOMAIN);
    expect(h.auth0.tickets).toEqual([{ kind: "second_step", sub: ALEX.sub }]);
  });

  it("will not remove a method when that would leave fewer than two", async () => {
    // An app and the code by email: two. Taking the app away would leave one.
    h.auth0.login(ALEX.sub).methods = [APP];
    const browser = h.browser();
    await signInAgain(browser, ALEX);
    const res = await browser.send(
      "DELETE",
      `/api/account/sign-in/methods/${encodeURIComponent(APP.id)}`,
    );
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe("keep_two");
    expect(h.auth0.login(ALEX.sub).methods).toEqual([APP]);
  });

  it("removes one when at least two others remain", async () => {
    h.auth0.login(ALEX.sub).methods = [APP, KEY];
    const browser = h.browser();
    await signInAgain(browser, ALEX);
    const res = await browser.send(
      "DELETE",
      `/api/account/sign-in/methods/${encodeURIComponent(APP.id)}`,
    );
    expect(res.status).toBe(204);
    expect(h.auth0.login(ALEX.sub).methods).toEqual([KEY]);
    expect((await settings(browser)).secondSteps.map((step) => step.kind)).toEqual([
      "key",
      "email",
    ]);
  });

  it("counts only what the person can really use: no code by email without a confirmed address", async () => {
    h.auth0.login(ALEX.sub).methods = [APP, KEY];
    const browser = h.browser();
    await signInAgain(browser, { ...ALEX, email_verified: false });
    const res = await browser.send(
      "DELETE",
      `/api/account/sign-in/methods/${encodeURIComponent(KEY.id)}`,
    );
    expect(res.status).toBe(409);
    expect(h.auth0.login(ALEX.sub).methods).toEqual([APP, KEY]);
  });
});

describe("removing a passkey", () => {
  it("removes it; the password still signs the person in", async () => {
    h.auth0.login(ALEX.sub).methods = [PASSKEY];
    const browser = h.browser();
    await signInAgain(browser, ALEX);
    const res = await browser.send(
      "DELETE",
      `/api/account/sign-in/methods/${encodeURIComponent(PASSKEY.id)}`,
    );
    expect(res.status).toBe(204);
    expect(h.auth0.login(ALEX.sub).methods).toEqual([]);
  });

  it("cannot remove a method from someone else's login, or one that does not exist", async () => {
    h.auth0.login(SAM.sub).methods = [{ ...PASSKEY, id: "passkey|sam" }];
    const browser = h.browser();
    await signInAgain(browser, ALEX);
    for (const id of ["passkey|sam", "nothing", "../../auth0|sam"]) {
      const res = await browser.send(
        "DELETE",
        `/api/account/sign-in/methods/${encodeURIComponent(id)}`,
      );
      expect(res.status).toBe(404);
    }
    expect(h.auth0.login(SAM.sub).methods).toHaveLength(1);
    expect(managementCalls().some((call) => call.startsWith("DELETE"))).toBe(false);
  });
});

describe("what the logs say", () => {
  it("records that a change was made, by id and kind, and nothing typed or returned", async () => {
    const lines: string[] = [];
    const spies = (["info", "warn", "error"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => {
        lines.push(parts.map(String).join(" "));
      }),
    );
    try {
      const browser = h.browser();
      await signInAgain(browser, ALEX);
      await browser.send("PUT", "/api/account/sign-in/username", { username: "alex_secret_name" });
      await browser.send("POST", "/api/account/sign-in/password");
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    const all = lines.join("\n");
    expect(all).toContain("account.sign_in_changed");
    expect(all).not.toContain("alex_secret_name");
    expect(all).not.toContain("ticket=");
    expect(all).not.toContain(ALEX.email);
  });
});
