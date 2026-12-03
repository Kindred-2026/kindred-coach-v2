import { readFileSync } from "node:fs";
import {
  eveningReflections,
  morningCheckIns,
  reminderDeliveries,
  reminderSettings,
  reminders,
  users,
} from "@kindred/db";
import { and, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PRIVACY_CONTACT_EMAIL } from "../src/shared/legal.ts";
import {
  DELIVERY_RECORD_DAYS,
  EMAIL_AGREEMENT_VERSION,
  type EmailReadiness,
  MAX_REMINDER_ATTEMPTS,
  REMINDER_GRACE_MINUTES,
  type ReminderKind,
  type ReminderSettings,
  reminderEmail,
  SENDER_NAME,
  type SmsReadiness,
} from "../src/shared/reminders.ts";
import { instantOf, nextOccurrence, wallTime } from "../src/shared/zone-time.ts";
import type { EmailSender } from "../src/worker/reminders/email.ts";
import { deliver, SUPPRESSED_IN_A_ROW, sendDueReminders } from "../src/worker/reminders/run.ts";
import { HOUSEKEEPING_CRON, REMINDERS_CRON, runScheduled } from "../src/worker/scheduled.ts";
import type { FakeIdentity } from "./fake-auth0.ts";
import { SMS_FROM } from "./fake-telnyx.ts";
import {
  APP_ORIGIN,
  type Browser,
  createHarness,
  EMAIL_FROM,
  type Harness,
  POSTAL_ADDRESS,
} from "./harness.ts";

const ALEX = { sub: "auth0|alex", email: "alex@example.com", email_verified: true };
const SAM = { sub: "auth0|sam", email: "sam@example.com", email_verified: true };
const THIRD = { sub: "auth0|robin", email: "robin@example.com", email_verified: true };

const ZONE = "America/Toronto";
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

const OFF = { on: false, at: "08:00" };
/** Settings as the page sends them: a morning reminder by email, agreed to. */
const MORNING_BY_EMAIL = {
  timeZone: ZONE,
  morning: { on: true, at: "07:30" },
  evening: { on: false, at: "20:00" },
  email: { on: true, agreedTo: EMAIL_AGREEMENT_VERSION },
  sms: { on: false },
};

let h: Harness;
const logged: string[] = [];

beforeAll(async () => {
  h = await createHarness();
});
beforeEach(async () => {
  await h.reset();
  logged.length = 0;
  for (const level of ["info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => {
      logged.push(parts.map(String).join(" "));
    });
  }
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => h.close());

async function signedIn(identity: FakeIdentity = ALEX): Promise<Browser> {
  const browser = h.browser();
  await h.signIn(browser, identity);
  await h.agree(browser);
  return browser;
}

async function errorCode(res: Response): Promise<string> {
  return ((await res.json()) as { error: { code: string } }).error.code;
}

type Answer = { settings: ReminderSettings; email: EmailReadiness; sms: SmsReadiness };

async function read(browser: Browser): Promise<Answer> {
  const res = await browser.request("/api/reminders");
  expect(res.status).toBe(200);
  return (await res.json()) as Answer;
}

async function save(browser: Browser, settings: unknown = MORNING_BY_EMAIL): Promise<Answer> {
  const res = await browser.send("PUT", "/api/reminders", settings);
  expect(res.status, logged.at(-1)).toBe(200);
  return (await res.json()) as Answer;
}

async function userId(identity = ALEX): Promise<string> {
  const [row] = await h.db.select().from(users).where(eq(users.auth0Sub, identity.sub));
  if (!row) throw new Error("expected a user");
  return row.id;
}

/** When a person's reminder is next due. */
async function dueAt(kind: ReminderKind = "morning", identity = ALEX): Promise<Date> {
  const [row] = await h.db
    .select()
    .from(reminders)
    .where(and(eq(reminders.userId, await userId(identity)), eq(reminders.kind, kind)));
  if (!row?.nextAt) throw new Error("expected a reminder that is on");
  return row.nextAt;
}

const after = (moment: Date, minutes: number) => new Date(moment.getTime() + minutes * MINUTE);

/** One run of the reminder job, as if the clock read `now`. */
const runAt = (now: Date) => runScheduled(h.env, { cron: REMINDERS_CRON, now, fetch: h.network });

const deliveries = () => h.db.select().from(reminderDeliveries).orderBy(reminderDeliveries.dueAt);

async function stopToken(identity = ALEX): Promise<string> {
  const [row] = await h.db
    .select()
    .from(reminderSettings)
    .where(eq(reminderSettings.userId, await userId(identity)));
  if (!row) throw new Error("expected settings");
  return row.stopToken;
}

/** The last thing the job logged about its own run. */
function runCounts(): Record<string, unknown> {
  const line = logged.findLast((entry) => entry.includes('"scheduled.reminders"'));
  if (!line) throw new Error("the reminders job logged nothing");
  return JSON.parse(line) as Record<string, unknown>;
}

describe("reminder settings", () => {
  it("start with everything off and the usual times offered", async () => {
    const alex = await signedIn();
    expect(await read(alex)).toEqual({
      settings: {
        timeZone: null,
        morning: { on: false, at: "08:00" },
        evening: { on: false, at: "20:00" },
        email: { on: false, stopped: null },
        sms: { on: false, stopped: null },
      },
      email: { address: ALEX.email, state: "ready", postalAddress: POSTAL_ADDRESS },
      sms: {
        number: null,
        confirmed: false,
        state: "no_phone",
        from: SMS_FROM,
        postalAddress: POSTAL_ADDRESS,
      },
    });
    expect(await h.db.select().from(reminderSettings)).toHaveLength(0);
  });

  it("are saved, and each reminder that is on gets the moment it is next due", async () => {
    const alex = await signedIn();
    const before = new Date();
    const saved = await save(alex, {
      ...MORNING_BY_EMAIL,
      evening: { on: true, at: "21:15" },
    });
    expect(saved.settings).toEqual({
      timeZone: ZONE,
      morning: { on: true, at: "07:30" },
      evening: { on: true, at: "21:15" },
      email: { on: true, stopped: null },
      sms: { on: false, stopped: null },
    });
    expect((await read(alex)).settings).toEqual(saved.settings);

    for (const [kind, at] of [
      ["morning", "07:30"],
      ["evening", "21:15"],
    ] as const) {
      const due = await dueAt(kind);
      expect(due).toEqual(nextOccurrence(at, ZONE, due.getTime() > 0 ? before : before).at);
      expect(wallTime(due, ZONE).time).toBe(at);
      expect(due.getTime()).toBeGreaterThan(before.getTime());
      expect(due.getTime() - before.getTime()).toBeLessThanOrEqual(25 * 60 * MINUTE);
    }
  });

  it("keep a reminder's time while it is switched off, with nothing due", async () => {
    const alex = await signedIn();
    await save(alex, { ...MORNING_BY_EMAIL, morning: { on: false, at: "06:45" } });
    expect((await read(alex)).settings.morning).toEqual({ on: false, at: "06:45" });
    const rows = await h.db.select().from(reminders);
    expect(rows.map((r) => r.nextAt)).toEqual([null, null]);
  });

  it("work the times out again when the time or the zone changes", async () => {
    const alex = await signedIn();
    await save(alex);
    await save(alex, { ...MORNING_BY_EMAIL, timeZone: "America/St_Johns" });
    const due = await dueAt();
    expect(wallTime(due, "America/St_Johns").time).toBe("07:30");
    await save(alex, { ...MORNING_BY_EMAIL, morning: { on: true, at: "12:00" } });
    expect(wallTime(await dueAt(), ZONE).time).toBe("12:00");
  });

  it("leave alone a reminder that was not changed, even one that has just come due", async () => {
    const alex = await signedIn();
    await save(alex);
    // Due two minutes ago, and the job has not run yet.
    const due = new Date(Date.now() - 2 * MINUTE);
    await h.db.update(reminders).set({ nextAt: due }).where(eq(reminders.kind, "morning"));

    // Saving the page again, and switching the other reminder on, must not skip it.
    await save(alex, { ...MORNING_BY_EMAIL, email: { on: true } });
    await save(alex, { ...MORNING_BY_EMAIL, evening: { on: true, at: "21:00" } });
    expect(await dueAt()).toEqual(due);

    await runAt(new Date());
    expect(h.email.sent.map((m) => m.subject)).toEqual(["Your morning check-in"]);
  });

  it("drop a reminder still waiting to go when its time is changed or it is switched off", async () => {
    for (const change of [
      { ...MORNING_BY_EMAIL, morning: { on: true, at: "07:45" } },
      { ...MORNING_BY_EMAIL, morning: { on: false, at: "07:30" } },
      { ...MORNING_BY_EMAIL, timeZone: "America/St_Johns" },
    ]) {
      await h.reset();
      const alex = await signedIn();
      await save(alex);
      const due = await dueAt();
      // Planned, refused for now, and so waiting for the next run.
      h.email.state.failures.push("E_RATE_LIMIT_EXCEEDED");
      await runAt(after(due, 1));
      expect(await deliveries()).toMatchObject([{ status: "queued" }]);

      await save(alex, { ...change, email: { on: true } });
      expect(await deliveries()).toHaveLength(0);
      await runAt(after(due, 6));
      expect(h.email.sent, JSON.stringify(change.morning)).toHaveLength(0);
    }
  });

  it("keep one that is waiting when something else on the page changes", async () => {
    const alex = await signedIn();
    await save(alex);
    const due = await dueAt();
    h.email.state.failures.push("E_RATE_LIMIT_EXCEEDED");
    await runAt(after(due, 1));
    await save(alex, { ...MORNING_BY_EMAIL, evening: { on: true, at: "21:00" } });
    await runAt(after(due, 6));
    expect(h.email.sent.map((m) => m.subject)).toEqual(["Your morning check-in"]);
  });

  it("belong to one person only", async () => {
    const alex = await signedIn();
    const sam = await signedIn(SAM);
    await save(alex);
    expect((await read(sam)).settings.timeZone).toBeNull();
    expect((await read(sam)).email.address).toBe(SAM.email);
    await save(sam, { ...MORNING_BY_EMAIL, morning: { on: true, at: "09:00" } });
    expect((await read(alex)).settings.morning.at).toBe("07:30");
  });

  it("need a signed-in person who has agreed to the terms, on the app's own pages", async () => {
    const stranger = h.browser();
    expect((await stranger.request("/api/reminders")).status).toBe(401);
    expect((await stranger.send("PUT", "/api/reminders", MORNING_BY_EMAIL)).status).toBe(401);

    const newcomer = h.browser();
    await h.signIn(newcomer, ALEX);
    expect(await errorCode(await newcomer.request("/api/reminders"))).toBe("agreement_required");
    expect(await errorCode(await newcomer.send("PUT", "/api/reminders", MORNING_BY_EMAIL))).toBe(
      "agreement_required",
    );

    const alex = await signedIn();
    const elsewhere = await alex.request("/api/reminders", {
      method: "PUT",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify(MORNING_BY_EMAIL),
    });
    expect(await errorCode(elsewhere)).toBe("cross_site_request");
    expect(await h.db.select().from(reminderSettings)).toHaveLength(0);
  });

  it("refuse times, zones and shapes that make no sense", async () => {
    const alex = await signedIn();
    const bad = [
      { ...MORNING_BY_EMAIL, morning: { on: true, at: "7:30" } },
      { ...MORNING_BY_EMAIL, morning: { on: true, at: "24:00" } },
      { ...MORNING_BY_EMAIL, morning: { on: "yes", at: "07:30" } },
      { ...MORNING_BY_EMAIL, timeZone: "Mars/Olympus_Mons" },
      { ...MORNING_BY_EMAIL, timeZone: "" },
      { ...MORNING_BY_EMAIL, evening: undefined },
      { ...MORNING_BY_EMAIL, email: { on: "true" } },
      { ...MORNING_BY_EMAIL, email: undefined },
      { ...MORNING_BY_EMAIL, sms: { on: "true" } },
      { ...MORNING_BY_EMAIL, sms: { agreedTo: "x" } },
      {},
    ];
    for (const settings of bad) {
      const res = await alex.send("PUT", "/api/reminders", settings);
      expect(res.status, JSON.stringify(settings)).toBe(400);
      expect(await errorCode(res)).toBe("invalid_request");
    }
    expect(await h.db.select().from(reminderSettings)).toHaveLength(0);

    const huge = await alex.send("PUT", "/api/reminders", {
      ...MORNING_BY_EMAIL,
      padding: "x".repeat(9000),
    });
    expect(huge.status).toBe(413);
  });
});

describe("switching email reminders on", () => {
  it("needs the person to have been shown the current wording", async () => {
    const alex = await signedIn();
    for (const agreedTo of [undefined, "2020-01-01", ""]) {
      const res = await alex.send("PUT", "/api/reminders", {
        ...MORNING_BY_EMAIL,
        email: { on: true, ...(agreedTo === undefined ? {} : { agreedTo }) },
      });
      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe("agreement_needed");
    }
    // Nothing is half-saved: not the times either.
    expect(await h.db.select().from(reminderSettings)).toHaveLength(0);
    expect(await h.db.select().from(reminders)).toHaveLength(0);
  });

  it("records when it was agreed to, once, until it is switched off and on again", async () => {
    const alex = await signedIn();
    const started = Date.now();
    await save(alex);
    const [first] = await h.db.select().from(reminderSettings);
    expect(first?.emailAgreedTo).toBe(EMAIL_AGREEMENT_VERSION);
    expect(first?.emailAgreedAt?.getTime()).toBeGreaterThanOrEqual(started - 1000);

    // Left on: no need to agree again, and the record does not move.
    await save(alex, { ...MORNING_BY_EMAIL, email: { on: true } });
    const [still] = await h.db.select().from(reminderSettings);
    expect(still?.emailOn).toBe(true);
    expect(still?.emailAgreedAt).toEqual(first?.emailAgreedAt);

    // Off, then on: agreeing is needed again and is recorded afresh.
    await save(alex, { ...MORNING_BY_EMAIL, email: { on: false } });
    expect((await read(alex)).settings.email.on).toBe(false);
    const again = await alex.send("PUT", "/api/reminders", {
      ...MORNING_BY_EMAIL,
      email: { on: true },
    });
    expect(await errorCode(again)).toBe("agreement_needed");
    await new Promise((resolve) => setTimeout(resolve, 5));
    await save(alex);
    const [second] = await h.db.select().from(reminderSettings);
    expect(second?.emailAgreedAt?.getTime()).toBeGreaterThan(first?.emailAgreedAt?.getTime() ?? 0);
  });

  it("needs an address that has been confirmed", async () => {
    const unconfirmed = await signedIn({ ...ALEX, email_verified: false });
    expect((await read(unconfirmed)).email).toMatchObject({ state: "unconfirmed" });
    const res = await unconfirmed.send("PUT", "/api/reminders", MORNING_BY_EMAIL);
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe("email_unavailable");

    const nameless = await signedIn({ sub: "auth0|nameless" });
    expect((await read(nameless)).email).toMatchObject({ address: null, state: "no_address" });
    expect(await errorCode(await nameless.send("PUT", "/api/reminders", MORNING_BY_EMAIL))).toBe(
      "email_unavailable",
    );
    expect(await h.db.select().from(reminderSettings)).toHaveLength(0);

    // The times can still be saved with email left off.
    await save(nameless, { ...MORNING_BY_EMAIL, email: { on: false } });
  });

  it("is not offered until the app has an address to send from and a mailing address", async () => {
    const alex = await signedIn();
    for (const missing of ["EMAIL_FROM", "POSTAL_ADDRESS"] as const) {
      for (const value of ["replace-me", "", "  "]) {
        const env = { ...h.env, [missing]: value };
        const asked = await h.app.request(
          `${APP_ORIGIN}/api/reminders`,
          { headers: { cookie: [...alex.cookies].map(([k, v]) => `${k}=${v}`).join("; ") } },
          env,
        );
        const answer = (await asked.json()) as Answer;
        expect(answer.email.state, `${missing}=${JSON.stringify(value)}`).toBe("not_set_up");
        expect(answer.email.postalAddress).toBeNull();
      }
    }
  });
});

describe("the reminder job", () => {
  it("sends one email when a reminder comes due, and sets the next for tomorrow", async () => {
    const alex = await signedIn();
    await save(alex);
    const due = await dueAt();

    await runAt(after(due, 1));

    expect(h.email.sent).toHaveLength(1);
    const [message] = h.email.sent;
    const token = await stopToken();
    expect(message).toMatchObject({
      from: { email: EMAIL_FROM, name: SENDER_NAME },
      to: ALEX.email,
      subject: "Your morning check-in",
      headers: {
        "List-Unsubscribe": `<${APP_ORIGIN}/api/reminders/stop?t=${token}>`,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
    });
    for (const body of [message?.text ?? "", message?.html ?? ""]) {
      expect(body).toContain("Your morning check-in is ready when you are.");
      expect(body).toContain(`${APP_ORIGIN}/morning`);
      expect(body).toContain(`${APP_ORIGIN}/reminders`);
      expect(body).toContain(`${APP_ORIGIN}/stop-reminders?t=${token}`);
      // Who sent it, where they are, and how to reach them.
      expect(body).toContain(SENDER_NAME);
      expect(body).toContain(POSTAL_ADDRESS);
      expect(body).toContain(PRIVACY_CONTACT_EMAIL);
    }

    expect(await deliveries()).toMatchObject([
      {
        userId: await userId(),
        kind: "morning",
        day: wallTime(due, ZONE).day,
        channel: "email",
        dueAt: due,
        status: "sent",
        reason: null,
        attempts: 1,
      },
    ]);
    // Tomorrow at the same time on the clock.
    const next = await dueAt();
    expect(next).toEqual(nextOccurrence("07:30", ZONE, due).at);
    expect(runCounts()).toMatchObject({ planned: 1, sent: 1, failed: 0, missed: 0 });
  });

  it("sends the evening one with its own words and link", async () => {
    const alex = await signedIn();
    await save(alex, { ...MORNING_BY_EMAIL, morning: OFF, evening: { on: true, at: "21:00" } });
    await runAt(after(await dueAt("evening"), 0));
    expect(h.email.sent).toHaveLength(1);
    expect(h.email.sent[0]?.subject).toBe("Your evening reflection");
    expect(h.email.sent[0]?.text).toContain(`${APP_ORIGIN}/evening`);
    expect(h.email.sent[0]?.text).not.toContain(`${APP_ORIGIN}/morning`);
  });

  it("sends nothing before the time", async () => {
    const alex = await signedIn();
    await save(alex);
    const due = await dueAt();
    await runAt(after(due, -1));
    expect(h.email.sent).toHaveLength(0);
    expect(await deliveries()).toHaveLength(0);
    expect(await dueAt()).toEqual(due);
  });

  it("never sends the same reminder twice, however often or however closely it runs", async () => {
    const alex = await signedIn();
    const sam = await signedIn(SAM);
    await save(alex);
    await save(sam);
    const now = after(await dueAt(), 2);

    await Promise.all([runAt(now), runAt(now), runAt(now)]);
    await runAt(now);
    await runAt(after(now, 5));

    expect(h.email.sent.map((m) => m.to).sort()).toEqual([ALEX.email, SAM.email]);
    expect(await deliveries()).toHaveLength(2);
  });

  it("sends one a day even when the time is moved later the same day", async () => {
    const alex = await signedIn();
    await save(alex);
    const due = await dueAt();
    await runAt(after(due, 1));
    expect(h.email.sent).toHaveLength(1);

    // As if the person then chose a time an hour later on the same day.
    const later = after(due, 60);
    await h.db.update(reminders).set({ nextAt: later }).where(eq(reminders.kind, "morning"));
    await runAt(after(later, 1));

    expect(h.email.sent).toHaveLength(1);
    expect(await deliveries()).toHaveLength(1);

    // And it has still moved on to the following day.
    expect((await dueAt()).getTime()).toBeGreaterThan(later.getTime());

    // Choosing a new time on the page keeps the record of what was already sent,
    // which is what stops a second one that day.
    await save(alex, { ...MORNING_BY_EMAIL, morning: { on: true, at: "07:31" } });
    await save(alex, { ...MORNING_BY_EMAIL, morning: { on: false, at: "07:31" } });
    expect(await deliveries()).toMatchObject([{ status: "sent" }]);
  });

  it("stays quiet when that day's check-in is already done", async () => {
    const alex = await signedIn();
    await save(alex, { ...MORNING_BY_EMAIL, evening: { on: true, at: "21:00" } });
    const id = await userId();
    const morning = await dueAt("morning");

    await h.db
      .insert(morningCheckIns)
      .values({ userId: id, day: wallTime(morning, ZONE).day, mentalLoad: "clear" });
    await runAt(after(morning, 1));
    expect(h.email.sent).toHaveLength(0);
    expect((await deliveries()).filter((d) => d.kind === "morning")).toMatchObject([
      { status: "skipped", reason: "already_done" },
    ]);

    // A morning check-in says nothing about the evening: that one still comes.
    await runAt(after(await dueAt("evening"), 1));
    expect(h.email.sent.map((m) => m.subject)).toEqual(["Your evening reflection"]);

    // Unless the evening reflection for that day is done too.
    await h.db.delete(reminderDeliveries);
    h.email.reset();
    await h.db
      .insert(eveningReflections)
      .values({ userId: id, day: wallTime(await dueAt("evening"), ZONE).day, mood: "okay" });
    await runAt(after(await dueAt("evening"), 1));
    expect(h.email.sent).toHaveLength(0);
  });

  it("is not put off by a check-in for a different day, or by someone else's", async () => {
    const alex = await signedIn();
    await signedIn(SAM);
    await save(alex);
    const due = await dueAt();
    const day = wallTime(due, ZONE).day;
    await h.db.insert(morningCheckIns).values([
      { userId: await userId(), day: wallTime(after(due, -24 * 60), ZONE).day },
      { userId: await userId(SAM), day },
    ]);
    await runAt(after(due, 1));
    expect(h.email.sent).toHaveLength(1);
  });

  it("still sends a little late, but gives up once the moment has passed", async () => {
    const alex = await signedIn();
    const sam = await signedIn(SAM);
    await save(alex);
    await runAt(after(await dueAt(), REMINDER_GRACE_MINUTES - 1));
    expect(h.email.sent).toHaveLength(1);

    await save(sam);
    const due = await dueAt("morning", SAM);
    await runAt(after(due, REMINDER_GRACE_MINUTES + 1));
    expect(h.email.sent).toHaveLength(1);
    const mine = (await deliveries()).filter((d) => d.dueAt.getTime() === due.getTime());
    expect(mine.at(-1)).toMatchObject({ status: "missed", reason: "late", attempts: 0 });
    expect(runCounts()).toMatchObject({ missed: 1, sent: 0 });
  });

  it("after a long stoppage, moves straight to the next one instead of replaying each day", async () => {
    const alex = await signedIn();
    await save(alex);
    const due = await dueAt();
    const now = after(due, 3 * 24 * 60 + 30);

    await runAt(now);
    await runAt(after(now, 5));

    expect(h.email.sent).toHaveLength(0);
    expect(await deliveries()).toMatchObject([{ status: "missed", dueAt: due }]);
    expect(await dueAt()).toEqual(nextOccurrence("07:30", ZONE, now).at);
  });

  it("plans nothing for someone with reminders on and no route to send them by", async () => {
    const alex = await signedIn();
    await save(alex, { ...MORNING_BY_EMAIL, email: { on: false } });
    const due = await dueAt();
    await runAt(after(due, 1));
    expect(h.email.sent).toHaveLength(0);
    expect(await deliveries()).toHaveLength(0);
    expect((await dueAt()).getTime()).toBeGreaterThan(due.getTime());
  });

  it("checks again at the last moment that the person still wants and can get it", async () => {
    const changes: [string, () => Promise<unknown>][] = [
      [
        "channel_off",
        async () => h.db.update(reminderSettings).set({ emailOn: false, emailStopped: "link" }),
      ],
      ["no_address", async () => h.db.update(users).set({ emailVerified: false })],
      ["no_address", async () => h.db.update(users).set({ email: null })],
      ["not_agreed", async () => h.db.update(users).set({ consentVersion: null })],
      // Agreed to the terms before they changed, and not yet to the terms as they are.
      ["not_agreed", async () => h.db.update(users).set({ consentVersion: "2000-01-01" })],
      ["reminder_off", async () => h.db.update(reminders).set({ on: false, nextAt: null })],
    ];
    for (const [reason, change] of changes) {
      await h.reset();
      const alex = await signedIn();
      await save(alex);
      const due = await dueAt();
      // Planned, and then the change, before it is sent.
      await h.db.insert(reminderDeliveries).values({
        userId: await userId(),
        kind: "morning",
        day: wallTime(due, ZONE).day,
        channel: "email",
        dueAt: due,
      });
      await change();
      await runAt(after(due, 1));
      expect(h.email.sent, reason).toHaveLength(0);
      expect(await deliveries(), reason).toMatchObject([{ status: "skipped", reason }]);
    }
  });

  it("tries again a few minutes later when the sender says not now", async () => {
    const alex = await signedIn();
    await save(alex);
    const due = await dueAt();

    h.email.state.failures.push("E_RATE_LIMIT_EXCEEDED");
    await runAt(after(due, 1));
    expect(h.email.sent).toHaveLength(0);
    expect(await deliveries()).toMatchObject([
      { status: "queued", reason: "rate_limited", attempts: 1 },
    ]);
    expect(runCounts()).toMatchObject({ put_back: 1, sent: 0 });

    await runAt(after(due, 6));
    expect(h.email.sent).toHaveLength(1);
    expect(await deliveries()).toMatchObject([{ status: "sent", reason: null, attempts: 2 }]);
  });

  it("stops trying after a few goes", async () => {
    const alex = await signedIn();
    await save(alex);
    const due = await dueAt();
    h.email.state.failures.push(
      ...Array.from({ length: MAX_REMINDER_ATTEMPTS + 2 }, () => "E_RATE_LIMIT_EXCEEDED"),
    );
    for (let run = 0; run < MAX_REMINDER_ATTEMPTS + 2; run++) await runAt(after(due, 1 + run));
    expect(h.email.state.calls).toBe(MAX_REMINDER_ATTEMPTS);
    expect(await deliveries()).toMatchObject([
      { status: "failed", reason: "rate_limited", attempts: MAX_REMINDER_ATTEMPTS },
    ]);
  });

  it("does not try again after a fault on the sender's side, which may have sent it", async () => {
    const alex = await signedIn();
    await save(alex);
    const due = await dueAt();
    h.email.state.failures.push("E_INTERNAL_SERVER_ERROR");
    await runAt(after(due, 1));
    await runAt(after(due, 6));
    expect(h.email.state.calls).toBe(1);
    expect(await deliveries()).toMatchObject([
      { status: "failed", reason: "sender_error", attempts: 1 },
    ]);
  });

  it("stops the whole run when the sender is refusing everything", async () => {
    const alex = await signedIn();
    const sam = await signedIn(SAM);
    await save(alex);
    await save(sam);
    const due = await dueAt();

    h.email.state.failures.push("E_DAILY_LIMIT_EXCEEDED");
    await runAt(after(due, 1));
    // One refusal was enough: the second person's was not even tried.
    expect(h.email.state.calls).toBe(1);
    expect((await deliveries()).map((d) => d.status)).toEqual(["queued", "queued"]);
    expect(logged.join("\n")).toContain("E_DAILY_LIMIT_EXCEEDED");

    // Both go once the limit has lifted.
    await runAt(after(due, 6));
    expect(h.email.sent).toHaveLength(2);
  });

  it("keeps a reminder waiting through a long refusal, then gives up when it is too late", async () => {
    const alex = await signedIn();
    await save(alex);
    const due = await dueAt();
    // Refused on many more runs than a single reminder's own tries.
    const runs = MAX_REMINDER_ATTEMPTS + 3;
    h.email.state.failures.push(...Array.from({ length: runs }, () => "E_DAILY_LIMIT_EXCEEDED"));
    for (let run = 0; run < runs; run++) await runAt(after(due, 1 + run * 5));
    expect(h.email.state.calls).toBe(runs);
    expect(await deliveries()).toMatchObject([{ status: "queued", reason: "daily_limit" }]);

    await runAt(after(due, REMINDER_GRACE_MINUTES + 1));
    expect(h.email.sent).toHaveLength(0);
    expect(await deliveries()).toMatchObject([{ status: "missed", reason: "late" }]);
  });

  it("has all its tries left after a long refusal: those were not tries of its own", async () => {
    const alex = await signedIn();
    await save(alex);
    const due = await dueAt();
    // The daily limit for three runs, as many as a reminder has tries.
    h.email.state.failures.push(...Array.from({ length: 3 }, () => "E_DAILY_LIMIT_EXCEEDED"));
    for (let run = 0; run < 3; run++) {
      await runAt(after(due, 1 + run * 5));
      expect(await deliveries()).toMatchObject([
        { status: "queued", reason: "daily_limit", attempts: 0 },
      ]);
    }
    // The limit lifts. An ordinary "not now" then gets the usual tries: the second
    // still leaves it waiting, and the third try sends it.
    h.email.state.failures.push("E_RATE_LIMIT_EXCEEDED", "E_RATE_LIMIT_EXCEEDED");
    await runAt(after(due, 16));
    await runAt(after(due, 21));
    expect(await deliveries()).toMatchObject([
      { status: "queued", reason: "rate_limited", attempts: 2 },
    ]);
    await runAt(after(due, 26));
    expect(await deliveries()).toMatchObject([{ status: "sent", attempts: MAX_REMINDER_ATTEMPTS }]);
    expect(h.email.sent).toHaveLength(1);
  });

  it("gives up for good on a fault in how sending is set up, and says so loudly", async () => {
    const alex = await signedIn();
    await save(alex);
    h.email.state.failures.push("E_SENDER_NOT_VERIFIED");
    const due = await dueAt();
    await runAt(after(due, 1));
    await runAt(after(due, 6));
    expect(h.email.state.calls).toBe(1);
    expect(await deliveries()).toMatchObject([{ status: "failed", reason: "sender_set_up" }]);
    expect(logged.some((l) => l.includes('"level":"error"') && l.includes("email_refused"))).toBe(
      true,
    );
  });

  it("keeps email on when a send is refused as suppressed: it may be the sender's address", async () => {
    const alex = await signedIn();
    await save(alex);
    h.email.state.suppressed.add(ALEX.email);
    const due = await dueAt();

    await runAt(after(due, 1));
    await runAt(after(due, 6));
    // Not tried again, and said loudly, since it may be the sender.
    expect(h.email.state.calls).toBe(1);
    expect(await deliveries()).toMatchObject([{ status: "failed", reason: "suppressed" }]);
    expect(logged.some((l) => l.includes('"level":"error"') && l.includes("email_refused"))).toBe(
      true,
    );
    expect(logged.some((l) => l.includes(ALEX.email))).toBe(false);
    // The person's email is left as they set it.
    expect((await read(alex)).settings.email).toEqual({ on: true, stopped: null });

    // Once the address is clear, the next day's reminder goes as usual.
    h.email.state.suppressed.clear();
    await runAt(after(await dueAt(), 1));
    expect(h.email.sent).toHaveLength(1);
  });

  it("stops email for the run when the sender's own address is suppressed", async () => {
    const people = [await signedIn(ALEX), await signedIn(SAM), await signedIn(THIRD)];
    for (const person of people) await save(person);
    const due = await dueAt();
    // The sender's address is suppressed: Cloudflare refuses every message with the
    // same code it uses for a suppressed recipient.
    h.email.state.failures.push(...Array.from({ length: 3 }, () => "E_RECIPIENT_SUPPRESSED"));

    await runAt(after(due, 1));
    expect(h.email.state.calls).toBe(SUPPRESSED_IN_A_ROW);
    const rows = await deliveries();
    expect(rows.filter((row) => row.reason === "suppressed")).toHaveLength(SUPPRESSED_IN_A_ROW);
    expect(rows.filter((row) => row.status === "queued")).toHaveLength(1);
    expect(logged.some((l) => l.includes("email_sender_suppressed"))).toBe(true);
    // Nobody's email is switched off for the sender's trouble.
    for (const person of people) {
      expect((await read(person)).settings.email).toEqual({ on: true, stopped: null });
    }

    // The sender is fixed: the one left waiting goes on the next run.
    h.email.state.failures.length = 0;
    await runAt(after(due, 6));
    expect(h.email.sent).toHaveLength(1);
  });

  it("does not try again when it cannot tell whether a message went", async () => {
    const alex = await signedIn();
    await save(alex);
    const due = await dueAt();
    h.email.state.broken = true;
    await runAt(after(due, 1));
    h.email.state.broken = false;
    await runAt(after(due, 6));

    expect(h.email.sent).toHaveLength(0);
    expect(h.email.state.calls).toBe(1);
    expect(await deliveries()).toMatchObject([{ status: "failed", reason: "unknown" }]);
  });

  it("gives up on a sender that never answers, or breaks, and does not try that one again", async () => {
    const senders: [string, EmailSender][] = [
      ["no_answer", { send: () => new Promise(() => undefined) }],
      ["unknown", { send: () => Promise.reject(new Error(`could not reach ${ALEX.email}`)) }],
    ];
    for (const [reason, email] of senders) {
      await h.reset();
      const alex = await signedIn();
      await save(alex);
      const due = await dueAt();
      const counts = await sendDueReminders(h.db, h.env, {
        now: after(due, 1),
        email,
        sms: null,
        sendTimeout: 30,
      });
      expect(counts, reason).toMatchObject({ failed: 1, put_back: 0, sent: 0 });
      expect(await deliveries(), reason).toMatchObject([{ status: "failed", reason }]);
      // The real sender is back for the next run, and is not asked.
      await runAt(after(due, 6));
      expect(h.email.state.calls, reason).toBe(0);
    }
  });

  it("hands each delivery to the sender once, even when two runs reach for it together", async () => {
    const alex = await signedIn();
    await save(alex);
    const due = await dueAt();
    const now = after(due, 1);
    const [waiting] = await h.db
      .insert(reminderDeliveries)
      .values({
        userId: await userId(),
        kind: "morning",
        day: wallTime(due, ZONE).day,
        channel: "email",
        dueAt: due,
      })
      .returning();
    if (!waiting) throw new Error("expected a delivery");
    const { cloudflareEmail } = await import("../src/worker/reminders/email.ts");
    const run = { now, email: cloudflareEmail(h.env.EMAIL), sms: null };

    const outcomes = await Promise.all(
      [1, 2, 3].map(() => deliver(h.db, h.env, run, waiting.id, now)),
    );
    expect(outcomes.map((o) => o.outcome).sort()).toEqual(["sent", null, null].sort());
    expect(h.email.sent).toHaveLength(1);
    expect(await deliveries()).toMatchObject([{ status: "sent", attempts: 1 }]);
  });

  it("leaves alone a delivery that is not due yet", async () => {
    const alex = await signedIn();
    await save(alex);
    const due = await dueAt();
    await h.db.insert(reminderDeliveries).values({
      userId: await userId(),
      kind: "morning",
      day: wallTime(due, ZONE).day,
      channel: "email",
      dueAt: due,
    });
    await runAt(after(due, -10));
    expect(h.email.sent).toHaveLength(0);
    expect(await deliveries()).toMatchObject([{ status: "queued", attempts: 0 }]);
  });

  it("writes off a delivery that was cut off part-way, without sending it again", async () => {
    const alex = await signedIn();
    await save(alex);
    const due = await dueAt();
    await h.db.insert(reminderDeliveries).values({
      userId: await userId(),
      kind: "morning",
      day: wallTime(due, ZONE).day,
      channel: "email",
      dueAt: due,
      status: "sending",
      attempts: 1,
      updatedAt: due,
    });

    await runAt(after(due, 5));
    expect(await deliveries()).toMatchObject([{ status: "sending" }]);
    await runAt(after(due, 16));
    expect(await deliveries()).toMatchObject([{ status: "failed", reason: "interrupted" }]);
    expect(h.email.state.calls).toBe(0);
  });

  it("fails plainly, without trying anyone, if sending stops being set up", async () => {
    const alex = await signedIn();
    const sam = await signedIn(SAM);
    await save(alex);
    await save(sam);
    const due = await dueAt();
    await runScheduled(
      { ...h.env, POSTAL_ADDRESS: "replace-me" },
      { cron: REMINDERS_CRON, now: after(due, 1) },
    );
    expect(h.email.state.calls).toBe(0);
    expect((await deliveries()).map((d) => `${d.status} ${d.reason}`).sort()).toEqual([
      "failed not_set_up",
      "queued null",
    ]);
  });

  // The clocks in west Greenland jump from 23:00 to midnight, so 23:30 that night
  // happens at 00:30 the next morning. (Skipped on a runtime whose zone data differs.)
  const NUUK = "America/Nuuk";
  const lateNight = instantOf("2027-03-27", "23:30", NUUK);
  it.skipIf(wallTime(lateNight, NUUK).day !== "2027-03-28")(
    "counts a reminder pushed past midnight by a clock change as the evening it was for",
    async () => {
      const alex = await signedIn();
      await save(alex, {
        ...MORNING_BY_EMAIL,
        timeZone: NUUK,
        morning: OFF,
        evening: { on: true, at: "23:30" },
      });
      await h.db.update(reminders).set({ nextAt: lateNight }).where(eq(reminders.kind, "evening"));

      await runAt(after(lateNight, 1));
      const next = await dueAt("evening");
      expect(next).toEqual(instantOf("2027-03-28", "23:30", NUUK));
      // The following night's is its own day and is sent too, not taken for a repeat.
      await runAt(after(next, 1));

      expect(h.email.sent).toHaveLength(2);
      expect((await deliveries()).map((d) => d.day)).toEqual(["2027-03-27", "2027-03-28"]);
    },
  );

  it("looks again tomorrow at a time zone the runtime does not know", async () => {
    const alex = await signedIn();
    await save(alex);
    const due = await dueAt();
    await h.db.update(reminderSettings).set({ timeZone: "Mars/Olympus_Mons" });
    const now = after(due, 1);
    await runAt(now);
    expect(h.email.sent).toHaveLength(0);
    expect(await deliveries()).toHaveLength(0);
    expect(await dueAt()).toEqual(new Date(now.getTime() + DAY));
    expect(logged.some((l) => l.includes("reminders.zone_unknown"))).toBe(true);
  });

  it("logs counts and ids only: no address, no link, nothing from the sender's errors", async () => {
    const alex = await signedIn();
    const sam = await signedIn(SAM);
    await save(alex);
    await save(sam);
    const token = await stopToken();
    h.email.state.failures.push("E_DELIVERY_FAILED");
    await runAt(after(await dueAt(), 1));

    const text = logged.join("\n");
    expect(text).toContain("scheduled.reminders");
    expect(text).toContain("reminders.failed");
    for (const secret of [ALEX.email, SAM.email, token, "Could not send"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("runs on its own schedule, apart from the hourly housekeeping", async () => {
    const alex = await signedIn();
    await save(alex);
    const due = await dueAt();
    // The housekeeping run sends no reminders, whichever name it is given.
    await runScheduled(h.env, { fetch: h.auth0.fetch, now: after(due, 1) });
    await runScheduled(h.env, {
      cron: HOUSEKEEPING_CRON,
      fetch: h.auth0.fetch,
      now: after(due, 1),
    });
    expect(h.email.sent).toHaveLength(0);
    expect(logged.some((l) => l.includes("scheduled.sessions_purged"))).toBe(true);

    // And the two schedules are the ones written in wrangler.jsonc.
    const config = readFileSync(`${import.meta.dirname}/../wrangler.jsonc`, "utf8");
    const crons = /"crons":\s*\[([^\]]*)\]/.exec(config)?.[1] ?? "";
    expect(JSON.parse(`[${crons}]`)).toEqual([REMINDERS_CRON, HOUSEKEEPING_CRON]);
  });
});

describe("the link in an email that stops them", () => {
  /** As a mail program calls it: no cookies, no Origin, a form body. */
  const oneClick = (token: string) =>
    h.app.request(
      `${APP_ORIGIN}/api/reminders/stop?t=${token}`,
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "List-Unsubscribe=One-Click",
      },
      h.env,
    );

  it("switches email reminders off with one request and no sign-in", async () => {
    const alex = await signedIn();
    const sam = await signedIn(SAM);
    await save(alex);
    await save(sam);
    const token = await stopToken();

    const res = await oneClick(token);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ stopped: true });
    expect((await read(alex)).settings.email).toEqual({ on: false, stopped: "link" });
    expect((await read(sam)).settings.email).toEqual({ on: true, stopped: null });

    // The times are untouched, and nothing more is sent to that person.
    expect((await read(alex)).settings.morning).toEqual({ on: true, at: "07:30" });
    await runAt(after(await dueAt(), 1));
    expect(h.email.sent.map((m) => m.to)).toEqual([SAM.email]);

    // Following the link a second time is not an error.
    expect((await oneClick(token)).status).toBe(200);
    expect((await read(alex)).settings.email.stopped).toBe("link");
  });

  it("works from the app's own page too, signed in or not", async () => {
    const alex = await signedIn();
    await save(alex);
    const res = await h.browser().send("POST", `/api/reminders/stop?t=${await stopToken()}`);
    expect(res.status).toBe(200);
    expect((await read(alex)).settings.email.on).toBe(false);
  });

  it("changes nothing when only visited, and hands over to the page that asks", async () => {
    const alex = await signedIn();
    await save(alex);
    const token = await stopToken();
    const res = await h.app.request(`${APP_ORIGIN}/api/reminders/stop?t=${token}`, {}, h.env);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`/stop-reminders?t=${token}`);
    expect((await read(alex)).settings.email.on).toBe(true);

    // A link mangled on the way reaches the same page, which says so, with nothing
    // of the mangled value carried along.
    for (const bad of ["short", "x".repeat(40).concat("<script>"), ""]) {
      const mangled = await h.app.request(
        `${APP_ORIGIN}/api/reminders/stop?t=${encodeURIComponent(bad)}`,
        {},
        h.env,
      );
      expect(mangled.status).toBe(303);
      expect(mangled.headers.get("location")).toBe("/stop-reminders");
    }
  });

  it("turns away a link that is not one of ours", async () => {
    const alex = await signedIn();
    await save(alex);
    const real = await stopToken();
    const wrong = `${real.slice(0, -4)}${real.endsWith("AAAA") ? "BBBB" : "AAAA"}`;
    for (const token of [wrong, "short", "", "a".repeat(200), `${real}%00`, "../../etc/passwd"]) {
      const res = await oneClick(token);
      expect(res.status, token).toBe(404);
      expect(await errorCode(res)).toBe("not_found");
    }
    expect((await read(alex)).settings.email.on).toBe(true);
  });

  it("stays the same link for as long as the settings exist", async () => {
    const alex = await signedIn();
    await save(alex);
    const token = await stopToken();
    // 32 random bytes, in a form that log redaction recognises as a secret.
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    await oneClick(token);
    await save(alex);
    // A link in an email sent last month must still work.
    expect(await stopToken()).toBe(token);
    expect((await oneClick(token)).status).toBe(200);
  });

  it("does not open any other door: other changes still need the app's own pages", async () => {
    const alex = await signedIn();
    const res = await alex.request("/api/reminders", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(MORNING_BY_EMAIL),
    });
    expect(await errorCode(res)).toBe("cross_site_request");
  });
});

describe("what is kept about reminders", () => {
  it("is in the person's export, without the value from the stop link", async () => {
    const alex = await signedIn();
    await save(alex);
    const due = await dueAt();
    await runAt(after(due, 1));
    const token = await stopToken();

    const res = await alex.request("/api/account/export");
    const text = await res.text();
    const exported = JSON.parse(text) as Record<string, unknown[]>;
    expect(exported.reminder_settings).toMatchObject([
      { timeZone: ZONE, emailOn: true, emailAgreedTo: EMAIL_AGREEMENT_VERSION },
    ]);
    expect(exported.reminders).toMatchObject([
      { kind: "evening", on: false },
      { kind: "morning", at: "07:30", on: true },
    ]);
    expect(exported.reminder_deliveries).toMatchObject([
      { kind: "morning", channel: "email", status: "sent" },
    ]);
    expect(text).not.toContain(token);
  });

  it("is each person's own: nobody's export holds anyone else's", async () => {
    const alex = await signedIn();
    const sam = await signedIn(SAM);
    await save(alex);
    await save(sam, { ...MORNING_BY_EMAIL, timeZone: "America/St_Johns" });
    const alexId = await userId();
    await runAt(after(await dueAt(), 1));
    await runAt(after(await dueAt("morning", SAM), 1));
    const all = await deliveries();
    const mine = all.filter((d) => d.userId === alexId);
    expect(mine.length).toBeGreaterThan(0);
    expect(all.length).toBeGreaterThan(mine.length);

    const exported = (await (await alex.request("/api/account/export")).json()) as Record<
      string,
      unknown[]
    >;
    expect(exported.reminder_settings).toMatchObject([{ timeZone: ZONE }]);
    expect(exported.reminders).toHaveLength(2);
    expect(exported.reminder_deliveries).toHaveLength(mine.length);
  });

  it("goes when the account is deleted", async () => {
    const alex = await signedIn();
    await save(alex);
    await runAt(after(await dueAt(), 1));
    expect((await alex.send("DELETE", "/api/account")).status).toBeLessThan(300);
    expect(await h.db.select().from(reminderSettings)).toHaveLength(0);
    expect(await h.db.select().from(reminders)).toHaveLength(0);
    expect(await deliveries()).toHaveLength(0);
  });

  it("forgets the record of each reminder after a set time", async () => {
    const alex = await signedIn();
    await save(alex);
    const id = await userId();
    const old = new Date(Date.now() - (DELIVERY_RECORD_DAYS + 1) * DAY);
    const recent = new Date(Date.now() - (DELIVERY_RECORD_DAYS - 1) * DAY);
    const row = (day: string, createdAt: Date, status: string) => ({
      userId: id,
      kind: "morning",
      day,
      channel: "email",
      dueAt: createdAt,
      createdAt,
      status,
    });
    await h.db
      .insert(reminderDeliveries)
      .values([
        row("2026-01-01", old, "sent"),
        row("2026-01-02", old, "missed"),
        row("2026-01-03", old, "queued"),
        row("2026-06-01", recent, "sent"),
      ]);

    await runScheduled(h.env, { cron: HOUSEKEEPING_CRON, fetch: h.auth0.fetch });
    expect((await deliveries()).map((d) => d.day).sort()).toEqual(["2026-01-03", "2026-06-01"]);
  });
});

describe("the words of a reminder email", () => {
  const input = {
    appUrl: "https://app.example",
    stopUrl: "https://app.example/stop-reminders?t=abc&x=<1>",
    postalAddress: 'Unit 5 "The Yard" <rear>, 1 Main St & 2nd Ave',
    contactEmail: "help@app.example",
  };

  it("say only that a check-in is ready", () => {
    for (const kind of ["morning", "evening"] as const) {
      const { subject, text, html } = reminderEmail({ kind, ...input });
      for (const part of [subject, text, html]) {
        // Nothing about how anyone is, and nothing that could only be about one person.
        expect(part).not.toMatch(/mood|medic|symptom|anxi|depress|therap|diagnos|dear |hi /i);
      }
      expect(text).toContain(`https://app.example/${kind}`);
      expect(text).toContain(input.stopUrl);
      expect(text).toContain(input.postalAddress);
      expect(text).toContain(input.contactEmail);
    }
  });

  it("keep an address with awkward characters from breaking the page", () => {
    const { html } = reminderEmail({ kind: "morning", ...input });
    expect(html).toContain("Unit 5 &quot;The Yard&quot; &lt;rear&gt;, 1 Main St &amp; 2nd Ave");
    expect(html).toContain('href="https://app.example/stop-reminders?t=abc&amp;x=&lt;1&gt;"');
    expect(html).not.toContain("<rear>");
  });
});
