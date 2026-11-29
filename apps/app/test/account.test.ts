import { accountDeletions, consents, sessions, users } from "@kindred/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CONSENT_VERSION } from "../src/shared/legal.ts";
import { USER_DATA_TABLES } from "../src/worker/account/user-data.ts";
import { runScheduled } from "../src/worker/scheduled.ts";
import { createHarness, type Harness } from "./harness.ts";

const ALEX = { sub: "auth0|alex", email: "alex@example.com", email_verified: true };
const SAM = { sub: "auth0|sam", email: "sam@example.com", email_verified: true };

const AGREE = {
  region: "AB",
  version: CONSENT_VERSION,
  adult: true,
  terms: true,
  healthInformation: true,
};

let h: Harness;

beforeAll(async () => {
  h = await createHarness();
});
beforeEach(() => h.reset());
afterAll(() => h.close());

async function profile(browser: ReturnType<Harness["browser"]>) {
  const res = await browser.request("/api/me");
  return ((await res.json()) as { user: Record<string, unknown> }).user;
}

describe("agreeing to the terms", () => {
  it("a new account has agreed to nothing and is not let into the app", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    expect(await profile(browser)).toMatchObject({ onboarded: false, region: null });
    expect(await h.db.select().from(consents)).toHaveLength(0);
  });

  it("records the age confirmation, the region, and each thing agreed to with its version", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    const res = await browser.send("POST", "/api/consent", AGREE);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { user: unknown }).user).toMatchObject({
      onboarded: true,
      region: "AB",
    });
    expect(await profile(browser)).toMatchObject({ onboarded: true, region: "AB" });

    const [user] = await h.db.select().from(users);
    expect(user?.adultConfirmedAt).toBeInstanceOf(Date);
    expect(user?.consentVersion).toBe(CONSENT_VERSION);

    const rows = await h.db.select().from(consents);
    expect(rows.map((r) => r.kind).sort()).toEqual(["health_information", "terms"]);
    for (const row of rows) {
      expect(row).toMatchObject({
        userId: user?.id,
        version: CONSENT_VERSION,
        region: "AB",
        withdrawnAt: null,
      });
      expect(row.grantedAt).toBeInstanceOf(Date);
    }
  });

  it("refuses unless every statement is actively confirmed, and saves nothing", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    const incomplete = [
      { ...AGREE, adult: false },
      { ...AGREE, terms: false },
      { ...AGREE, healthInformation: false },
      { ...AGREE, adult: "yes" },
      { ...AGREE, adult: undefined },
      { ...AGREE, region: "" },
      { ...AGREE, region: "Atlantis" },
      {},
    ];
    for (const body of incomplete) {
      const res = await browser.send("POST", "/api/consent", body);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        "invalid_request",
      );
    }
    expect(await h.db.select().from(consents)).toHaveLength(0);
    expect(await profile(browser)).toMatchObject({ onboarded: false, region: null });
  });

  it("turns away people in Quebec or outside Canada, and saves nothing about them", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    for (const region of ["QC", "OUTSIDE_CA"]) {
      const res = await browser.send("POST", "/api/consent", { ...AGREE, region });
      expect(res.status).toBe(422);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        "region_unavailable",
      );
    }
    expect(await h.db.select().from(consents)).toHaveLength(0);
    const [user] = await h.db.select().from(users);
    expect(user).toMatchObject({ region: null, adultConfirmedAt: null, consentVersion: null });
  });

  it("accepts every other province and territory", async () => {
    for (const region of ["BC", "MB", "NB", "NL", "NT", "NS", "NU", "ON", "PE", "SK", "YT"]) {
      await h.reset();
      const browser = h.browser();
      await h.signIn(browser, ALEX);
      expect((await h.agree(browser, region)).status).toBe(200);
    }
  });

  it("rejects agreement to a version of the terms that is no longer current", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    const res = await browser.send("POST", "/api/consent", { ...AGREE, version: "2020-01-01" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("stale_version");
    expect(await h.db.select().from(consents)).toHaveLength(0);
  });

  it("does not record the same agreement twice", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    expect((await h.agree(browser)).status).toBe(200);
    expect((await h.agree(browser)).status).toBe(200);
    expect(await h.db.select().from(consents)).toHaveLength(2);
  });

  it("asks again when the terms change, and keeps the earlier record", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    await h.agree(browser);
    // What the database looks like for someone who agreed to an earlier version.
    await h.db.update(users).set({ consentVersion: "2020-01-01" });
    await h.db.update(consents).set({ version: "2020-01-01" });
    const [before] = await h.db.select().from(users);

    expect(await profile(browser)).toMatchObject({ onboarded: false, region: "AB" });
    expect((await h.agree(browser)).status).toBe(200);
    expect(await profile(browser)).toMatchObject({ onboarded: true });

    const versions = (await h.db.select().from(consents)).map((r) => r.version).sort();
    expect(versions).toEqual(["2020-01-01", "2020-01-01", CONSENT_VERSION, CONSENT_VERSION]);
    // The age confirmation keeps its original date.
    const [after] = await h.db.select().from(users);
    expect(after?.adultConfirmedAt).toEqual(before?.adultConfirmedAt);
  });

  it("withdrawing is recorded and closes the app until the person agrees again", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    await h.agree(browser);

    const res = await browser.send("DELETE", "/api/consent");
    expect(res.status).toBe(200);
    expect(await profile(browser)).toMatchObject({ onboarded: false });
    for (const row of await h.db.select().from(consents)) {
      expect(row.withdrawnAt).toBeInstanceOf(Date);
    }

    await h.agree(browser);
    expect(await profile(browser)).toMatchObject({ onboarded: true });
    const rows = await h.db.select().from(consents);
    expect(rows).toHaveLength(4);
    expect(rows.filter((r) => r.withdrawnAt === null)).toHaveLength(2);
  });

  it("only ever changes the signed-in person's own record", async () => {
    const alex = h.browser();
    const sam = h.browser();
    await h.signIn(alex, ALEX);
    await h.signIn(sam, SAM);
    await h.agree(alex);
    await h.agree(sam, "ON");

    await alex.send("DELETE", "/api/consent");
    expect(await profile(alex)).toMatchObject({ onboarded: false });
    expect(await profile(sam)).toMatchObject({ onboarded: true, region: "ON" });
    const [samRow] = await h.db.select().from(users).where(eq(users.auth0Sub, SAM.sub));
    const samConsents = await h.db
      .select()
      .from(consents)
      .where(eq(consents.userId, samRow?.id ?? ""));
    expect(samConsents.every((r) => r.withdrawnAt === null && r.region === "ON")).toBe(true);
  });

  it("cannot be given or withdrawn by another website, or without signing in", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    const crossSite = await browser.request("/api/consent", {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify(AGREE),
    });
    expect(crossSite.status).toBe(403);
    expect(await h.db.select().from(consents)).toHaveLength(0);

    await h.agree(browser);
    const crossSiteWithdraw = await browser.request("/api/consent", {
      method: "DELETE",
      headers: { origin: "https://evil.example" },
    });
    expect(crossSiteWithdraw.status).toBe(403);
    expect(await profile(browser)).toMatchObject({ onboarded: true });

    const stranger = h.browser();
    expect((await stranger.send("POST", "/api/consent", AGREE)).status).toBe(401);
    expect((await stranger.send("DELETE", "/api/consent")).status).toBe(401);
  });
});

describe("downloading my data", () => {
  it("returns the account, what was agreed to and the sign-in history, as a file", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    await h.agree(browser);
    await browser.send("PATCH", "/api/me", { displayName: "Alex", timezone: "America/Edmonton" });

    const res = await browser.request("/api/account/export");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain("attachment");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const data = (await res.json()) as Record<string, unknown>;

    expect(data.account).toMatchObject({
      signInId: ALEX.sub,
      email: ALEX.email,
      displayName: "Alex",
      timezone: "America/Edmonton",
      region: "AB",
      consentVersion: CONSENT_VERSION,
    });
    expect(data.consents).toHaveLength(2);
    expect(data.sessions).toHaveLength(1);
    // Every registered table appears, even when empty.
    for (const table of Object.keys(USER_DATA_TABLES)) expect(data).toHaveProperty(table);
  });

  it("contains nothing about anyone else and no sign-in credentials", async () => {
    const alex = h.browser();
    const sam = h.browser();
    await h.signIn(alex, ALEX);
    await h.signIn(sam, SAM);
    await h.agree(sam, "ON");

    const text = await (await alex.request("/api/account/export")).text();
    expect(text).toContain(ALEX.email);
    expect(text).not.toContain(SAM.email);
    expect(text).not.toContain(SAM.sub);
    const data = JSON.parse(text) as { consents: unknown[]; sessions: unknown[] };
    expect(data.consents).toHaveLength(0);
    expect(data.sessions).toHaveLength(1);
    for (const session of await h.db.select().from(sessions)) {
      expect(text).not.toContain(session.id);
    }
  });

  it("works for someone who has not agreed to the terms, and needs a session", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    expect((await browser.request("/api/account/export")).status).toBe(200);
    expect((await h.browser().request("/api/account/export")).status).toBe(401);
  });
});

describe("every table that holds a person's data", () => {
  it("is in the export, and is emptied when the account is deleted", async () => {
    const referencing = await h.db.execute<{ table: string; on_delete: string }>(sql`
      select conrelid::regclass::text as "table", confdeltype::text as on_delete
      from pg_constraint
      where contype = 'f' and confrelid = 'public.users'::regclass
    `);
    const tables = referencing.rows.map((r) => r.table).sort();
    expect(tables).toEqual(Object.keys(USER_DATA_TABLES).sort());
    // "c" is ON DELETE CASCADE: the rows go when the user goes. The one exception is
    // the count of codes texted, which must outlast the account for its day, or
    // deleting an account would be a way to text a phone without limit. Its rows lose
    // the account ("n" is ON DELETE SET NULL) and hold nothing else about a person:
    // a time and a keyed hash of a number.
    for (const row of referencing.rows) {
      expect(row.on_delete, row.table).toBe(row.table === "phone_codes_sent" ? "n" : "c");
    }
    const kept = await h.db.execute<{ column: string }>(sql`
      select column_name::text as "column" from information_schema.columns
      where table_schema = 'public' and table_name = 'phone_codes_sent'
    `);
    expect(kept.rows.map((r) => r.column).sort()).toEqual([
      "id",
      "number_key",
      "sent_at",
      "user_id",
    ]);

    // A table that names a user without that link would escape both checks above.
    const named = await h.db.execute<{ table: string }>(sql`
      select table_name::text as "table" from information_schema.columns
      where table_schema = 'public' and column_name = 'user_id'
    `);
    const unlinked = named.rows.map((r) => r.table).filter((t) => !tables.includes(t));
    expect(unlinked).toEqual(["account_deletions"]);
  });
});

describe("deleting my account", () => {
  it("removes every row, the Auth0 login and the session, and leaves no personal details", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    await h.agree(browser);

    const res = await browser.send("DELETE", "/api/account");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { redirectTo: string }).redirectTo).toMatch(/^https:\/\//);

    expect(await h.db.select().from(users)).toHaveLength(0);
    expect(await h.db.select().from(sessions)).toHaveLength(0);
    expect(await h.db.select().from(consents)).toHaveLength(0);
    expect(h.auth0.deletedUsers).toEqual([ALEX.sub]);
    expect(browser.cookies.has("__Host-kc_session")).toBe(false);
    expect((await browser.request("/api/me")).status).toBe(401);

    const ledger = await h.db.select().from(accountDeletions);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ auth0Sub: null, attempts: 1, lastError: null });
    expect(ledger[0]?.completedAt).toBeInstanceOf(Date);
    const kept = JSON.stringify(ledger);
    expect(kept).not.toContain(ALEX.email);
    expect(kept).not.toContain(ALEX.sub);
  });

  it("signs the person out everywhere and touches nobody else", async () => {
    const phone = h.browser();
    const laptop = h.browser();
    const sam = h.browser();
    await h.signIn(phone, ALEX);
    await h.signIn(laptop, ALEX);
    await h.signIn(sam, SAM);
    await h.agree(sam, "ON");

    expect((await phone.send("DELETE", "/api/account")).status).toBe(200);
    expect((await laptop.request("/api/me")).status).toBe(401);
    expect(await profile(sam)).toMatchObject({ email: SAM.email, onboarded: true });
    expect(await h.db.select().from(consents)).toHaveLength(2);
    expect(h.auth0.deletedUsers).toEqual([ALEX.sub]);
  });

  it("lets the same person start again afterwards with a clean account", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    await h.agree(browser);
    await browser.send("DELETE", "/api/account");

    const { callback } = await h.signIn(browser, ALEX);
    expect(callback.headers.get("location")).toBe("/");
    expect(await profile(browser)).toMatchObject({ onboarded: false, region: null });
  });

  it("works for someone who never agreed to the terms", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    expect((await browser.send("DELETE", "/api/account")).status).toBe(200);
    expect(await h.db.select().from(users)).toHaveLength(0);
  });

  it("cannot be triggered by another website, or without signing in", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    const res = await browser.request("/api/account", {
      method: "DELETE",
      headers: { origin: "https://evil.example" },
    });
    expect(res.status).toBe(403);
    expect(await h.db.select().from(users)).toHaveLength(1);
    expect((await h.browser().send("DELETE", "/api/account")).status).toBe(401);
    expect(h.auth0.deletedUsers).toEqual([]);
  });

  it("when Auth0 is unreachable: deletes our copy at once and finishes the rest later", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    await h.agree(browser);

    h.auth0.network.down = true;
    const res = await browser.send("DELETE", "/api/account");
    expect(res.status).toBe(200);
    expect(await h.db.select().from(users)).toHaveLength(0);
    expect(await h.db.select().from(consents)).toHaveLength(0);
    expect((await browser.request("/api/me")).status).toBe(401);
    let [ledger] = await h.db.select().from(accountDeletions);
    expect(ledger).toMatchObject({
      auth0Sub: ALEX.sub,
      completedAt: null,
      attempts: 1,
      lastError: "auth0_unreachable",
    });

    // Still unreachable an hour later: the job reports failure-free but keeps the work.
    await runScheduled(h.env, { fetch: h.auth0.fetch });
    [ledger] = await h.db.select().from(accountDeletions);
    expect(ledger).toMatchObject({ completedAt: null, attempts: 2 });

    // Signing in before the deletion has finished would create a half-deleted account.
    h.auth0.network.down = false;
    const { callback } = await h.signIn(h.browser(), ALEX);
    expect(callback.headers.get("location")).toBe("/?signin=closing");
    expect(await h.db.select().from(users)).toHaveLength(0);
    expect(await h.db.select().from(sessions)).toHaveLength(0);

    await runScheduled(h.env, { fetch: h.auth0.fetch });
    [ledger] = await h.db.select().from(accountDeletions);
    expect(ledger).toMatchObject({ auth0Sub: null, attempts: 3, lastError: null });
    expect(ledger?.completedAt).toBeInstanceOf(Date);
    expect(h.auth0.deletedUsers).toEqual([ALEX.sub]);

    // Finished work is not repeated, and the person can now sign up afresh.
    await runScheduled(h.env, { fetch: h.auth0.fetch });
    expect(h.auth0.deletedUsers).toEqual([ALEX.sub]);
    const again = await h.signIn(h.browser(), ALEX);
    expect(again.callback.headers.get("location")).toBe("/");
  });

  it("when the app lacks permission to delete Auth0 logins: says so in the record and keeps trying", async () => {
    const browser = h.browser();
    await h.signIn(browser, ALEX);
    h.auth0.management.authorised = false;

    expect((await browser.send("DELETE", "/api/account")).status).toBe(200);
    expect(await h.db.select().from(users)).toHaveLength(0);
    const [ledger] = await h.db.select().from(accountDeletions);
    expect(ledger).toMatchObject({ completedAt: null, lastError: "auth0_token_403" });
    expect(h.auth0.deletedUsers).toEqual([]);

    h.auth0.management.authorised = true;
    await runScheduled(h.env, { fetch: h.auth0.fetch });
    expect(h.auth0.deletedUsers).toEqual([ALEX.sub]);
  });
});
