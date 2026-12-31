import {
  morningCheckIns,
  phoneCodesSent,
  phones,
  reminderDeliveries,
  reminderSettings,
  reminders,
  users,
} from "@kindred/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PRIVACY_CONTACT_EMAIL } from "../src/shared/legal.ts";
import { toE164 } from "../src/shared/phone.ts";
import {
  EMAIL_AGREEMENT_VERSION,
  type EmailReadiness,
  MAX_REMINDER_ATTEMPTS,
  PHONE_CODE_MINUTES,
  PHONE_CODE_TRIES,
  PHONE_CODES_PER_DAY,
  PHONE_CODES_PER_HOUR,
  PHONE_CODES_PER_NUMBER_PER_DAY,
  phoneCodeText,
  REMINDER_GRACE_MINUTES,
  type ReminderKind,
  type ReminderSettings,
  reminderText,
  SENDER_NAME,
  SMS_AGREEMENT_VERSION,
  type SmsReadiness,
  smsAgreement,
} from "../src/shared/reminders.ts";
import { wallTime } from "../src/shared/zone-time.ts";
import type { Bindings } from "../src/worker/env.ts";
import { cloudflareEmail } from "../src/worker/reminders/email.ts";
import { sendDueReminders } from "../src/worker/reminders/run.ts";
import { type SmsSender, telnyxSms } from "../src/worker/reminders/sms.ts";
import { HOUSEKEEPING_CRON, REMINDERS_CRON, runScheduled } from "../src/worker/scheduled.ts";
import type { FakeIdentity } from "./fake-auth0.ts";
import {
  createFakeTelnyx,
  gsm7Length,
  type Refusal,
  refusal,
  SMS_FROM,
  TELNYX_API_KEY,
  type Trouble,
} from "./fake-telnyx.ts";
import {
  APP_ORIGIN,
  type Browser,
  createHarness,
  type Harness,
  POSTAL_ADDRESS,
} from "./harness.ts";

/*
 * Reminders by text message, through the app's real addresses and the real job, with
 * a stand-in for Telnyx that keeps Telnyx's rules. Every phone number here is from the
 * range set aside for examples (555-01xx), so none of them is anybody's.
 */

const ALEX = { sub: "auth0|alex", email: "alex@example.com", email_verified: true };
const SAM = { sub: "auth0|sam", email: "sam@example.com", email_verified: true };
const KIM = { sub: "auth0|kim", email: "kim@example.com", email_verified: true };

const PHONE = "+17805550123";
const OTHER_PHONE = "+14165550188";
/** A different example number for each of n = 0 to 99. */
const phoneNumber = (n: number) => `+1587555${String(100 + n).padStart(4, "0")}`;

const ZONE = "America/Toronto";
const MINUTE = 60 * 1000;

/**
 * Settings as the page sends them: a morning reminder by text message, agreed to. The
 * agreement names the number its wording showed, as the server gave it.
 */
const MORNING_BY_TEXT = {
  timeZone: ZONE,
  morning: { on: true, at: "07:30" },
  evening: { on: false, at: "20:00" },
  email: { on: false },
  sms: { on: true, agreedTo: SMS_AGREEMENT_VERSION, number: PHONE },
};
const BY_BOTH = { ...MORNING_BY_TEXT, email: { on: true, agreedTo: EMAIL_AGREEMENT_VERSION } };
const TEXTS_OFF = { ...MORNING_BY_TEXT, sms: { on: false } };
/** As the page sends them when texts were on already: nothing to agree to again. */
const TEXTS_ON_AGAIN = { ...MORNING_BY_TEXT, sms: { on: true } };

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
afterEach(() => {
  vi.restoreAllMocks();
  // Whatever a test was about, no text may ever take more than one message to carry.
  expect(h.telnyx.sent.filter((text) => text.parts !== 1)).toEqual([]);
});
afterAll(() => h.close());

async function signedIn(identity: FakeIdentity = ALEX): Promise<Browser> {
  const browser = h.browser();
  await h.signIn(browser, identity);
  await h.agree(browser);
  return browser;
}

type Problem = { error: { code: string; message: string } };
const problem = async (res: Response) => ((await res.json()) as Problem).error;
const errorCode = async (res: Response) => (await problem(res)).code;

type Answer = { settings: ReminderSettings; email: EmailReadiness; sms: SmsReadiness };

async function read(browser: Browser): Promise<Answer> {
  const res = await browser.request("/api/reminders");
  expect(res.status).toBe(200);
  return (await res.json()) as Answer;
}

async function save(browser: Browser, settings: unknown = MORNING_BY_TEXT): Promise<Answer> {
  const res = await browser.send("PUT", "/api/reminders", settings);
  expect(res.status, logged.at(-1)).toBe(200);
  return (await res.json()) as Answer;
}

/** The same settings, agreed to for another number than the usual one. */
function namingNumber<S extends { sms: { on: boolean; agreedTo?: string } }>(
  settings: S,
  number: string,
): S {
  return settings.sms.agreedTo === undefined
    ? settings
    : { ...settings, sms: { ...settings.sms, number } };
}

/** The same request a browser would send, to a copy of the app set up differently. */
function elsewhere(browser: Browser, env: Bindings, method: string, path: string, body?: unknown) {
  return h.app.request(
    `${APP_ORIGIN}${path}`,
    {
      method,
      headers: {
        cookie: [...browser.cookies].map(([k, v]) => `${k}=${v}`).join("; "),
        origin: APP_ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    env,
  );
}

const givePhone = (browser: Browser, number: string = PHONE) =>
  browser.send("PUT", "/api/reminders/phone", { number });
const enterCode = (browser: Browser, code: string) =>
  browser.send("POST", "/api/reminders/phone/confirm", { code });

/** The code in the latest text to a number, read as the person holding the phone would. */
function codeTextedTo(number: string = PHONE): string {
  const text = h.telnyx.sent.findLast((message) => message.to === number)?.text ?? "";
  const code = /your code is ([0-9]{6})\./.exec(text)?.[1];
  if (!code) throw new Error("no code was texted to that number");
  return code;
}

/** A code that is certainly not the one given. */
const wrong = (code: string) => (code === "000000" ? "000001" : "000000");

/** Gives a number and enters the code texted to it. */
async function confirmPhone(browser: Browser, number: string = PHONE): Promise<void> {
  expect((await givePhone(browser, number)).status, logged.at(-1)).toBe(200);
  expect((await enterCode(browser, codeTextedTo(number))).status).toBe(200);
}

/** Someone signed in, with a confirmed phone and a morning reminder by text message. */
async function byText(
  identity: FakeIdentity = ALEX,
  number: string = PHONE,
  settings: typeof MORNING_BY_TEXT = MORNING_BY_TEXT,
): Promise<Browser> {
  const browser = await signedIn(identity);
  await confirmPhone(browser, number);
  await save(browser, namingNumber(settings, number));
  return browser;
}

async function userId(identity = ALEX): Promise<string> {
  const [row] = await h.db.select().from(users).where(eq(users.auth0Sub, identity.sub));
  if (!row) throw new Error("expected a user");
  return row.id;
}

async function phoneRow(identity = ALEX) {
  const [row] = await h.db
    .select()
    .from(phones)
    .where(eq(phones.userId, await userId(identity)));
  return row;
}

/** Moves the record of every code sent so far this many minutes into the past. */
const minutesPass = (minutes: number) =>
  h.db.execute(
    sql`update phone_codes_sent set sent_at = sent_at - make_interval(mins => ${minutes})`,
  );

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
const runAt = (now: Date, env: Bindings = h.env) =>
  runScheduled(env, { cron: REMINDERS_CRON, now, fetch: h.network });

const deliveries = () =>
  h.db
    .select()
    .from(reminderDeliveries)
    .orderBy(reminderDeliveries.dueAt, reminderDeliveries.channel);

/** A text planned and still waiting, as the job would have left it. */
async function waitingText(identity = ALEX, due: Date = new Date(Date.now() - MINUTE)) {
  const [row] = await h.db
    .insert(reminderDeliveries)
    .values({
      userId: await userId(identity),
      kind: "morning",
      day: wallTime(due, ZONE).day,
      channel: "sms",
      dueAt: due,
    })
    .returning();
  if (!row) throw new Error("expected a delivery");
  return row;
}

/** As Telnyx calls its webhook: no cookies, no Origin. */
const hook = (body: string, headers: Record<string, string>, env: Bindings = h.env) =>
  h.app.request(
    `${APP_ORIGIN}/api/telnyx/webhook`,
    { method: "POST", headers: { "content-type": "application/json", ...headers }, body },
    env,
  );
const signedHook = async (body: string) => hook(body, await h.telnyx.sign(body));

/**
 * True when a secret is anywhere in the logs. Digits are looked for as a number
 * standing on its own, so that a run of digits inside a request id is not taken for it.
 */
function logMentions(secret: string): boolean {
  const text = logged.join("\n");
  if (!/^[0-9]+$/.test(secret)) return text.includes(secret);
  return new RegExp(`(?<![0-9a-f])${secret}(?![0-9a-f])`).test(text);
}

const settingsRow = async (identity = ALEX) => {
  const [row] = await h.db
    .select()
    .from(reminderSettings)
    .where(eq(reminderSettings.userId, await userId(identity)));
  return row;
};

describe("a phone number, as people type it", () => {
  it("is taken in the usual ways of writing a Canadian or US number", () => {
    for (const typed of [
      "780-555-0123",
      "(780) 555 0123",
      "(780) 555-0123",
      "+1 780 555 0123",
      "1 780 555 0123",
      "1-780-555-0123",
      "780.555.0123",
      "7805550123",
      "17805550123",
      "+17805550123",
      "  780 555 0123  ",
    ]) {
      expect(toE164(typed), typed).toBe(PHONE);
    }
  });

  it("is refused when it is not a Canadian or US number", () => {
    for (const typed of [
      "",
      "555-0123",
      "780-555-012",
      "780-555-01234",
      "+44 20 7946 0958",
      "011 44 20 7946 0958",
      "+2 780 555 0123",
      "+780 555 0123",
      "2 780 555 0123",
      // An area code, and the three digits after it, never begin with 0 or 1.
      "080-555-0123",
      "180-555-0123",
      "780-055-0123",
      "780-155-0123",
      // Share "+1" with Canada and the US, but are other countries.
      "+1 876 555 0123",
      "(809) 555-0123",
      "1 441 555 0123",
      "780-555-0123 ext 4",
      "call me on 780-555-0123",
      "780-555-0123\n+17805550124",
      "７８０-555-0123",
      "phone",
    ]) {
      expect(toE164(typed), typed).toBeNull();
    }
  });
});

describe("giving a phone number", () => {
  it("stores it unconfirmed, in one form, and texts a 6-digit code to it", async () => {
    const alex = await signedIn();
    const started = Date.now();
    const res = await givePhone(alex, "(780) 555-0123");
    expect(res.status).toBe(200);
    expect(((await res.json()) as Answer).sms).toEqual({
      number: PHONE,
      confirmed: false,
      state: "unconfirmed",
      from: SMS_FROM,
      postalAddress: POSTAL_ADDRESS,
    });

    expect(h.telnyx.sent).toHaveLength(1);
    const [text] = h.telnyx.sent;
    const code = codeTextedTo();
    expect(text).toMatchObject({ from: SMS_FROM, to: PHONE });
    expect(text?.text).toBe(`Kindred Coach: your code is ${code}. It expires in 10 minutes.`);
    expect(text?.text).toBe(phoneCodeText(code));

    const row = await phoneRow();
    expect(row).toMatchObject({ number: PHONE, confirmedAt: null, codeTries: 0 });
    // What is stored is a keyed hash, never the code.
    expect(row?.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(code);
    const lasts = (row?.codeExpiresAt?.getTime() ?? 0) - started;
    expect(lasts).toBeGreaterThan((PHONE_CODE_MINUTES - 1) * MINUTE);
    expect(lasts).toBeLessThanOrEqual(PHONE_CODE_MINUTES * MINUTE + 5000);
  });

  it("takes each usual way of writing a number, and refuses what is not one", async () => {
    const alex = await signedIn();
    for (const typed of ["780-555-0123", "(780) 555 0123", "+1 780 555 0123", "1 780 555 0123"]) {
      // Each one starts with nothing given and nothing counted against the limits.
      await h.db.delete(phones);
      await h.db.delete(phoneCodesSent);
      expect((await givePhone(alex, typed)).status, typed).toBe(200);
      expect((await phoneRow())?.number, typed).toBe(PHONE);
    }
    await h.db.delete(phones);
    await h.db.delete(phoneCodesSent);
    h.telnyx.reset();

    for (const typed of ["", "555-0123", "+44 20 7946 0958", "+1 876 555 0123", "780-155-0123"]) {
      const res = await givePhone(alex, typed);
      expect(res.status, typed).toBe(400);
      expect(await errorCode(res)).toBe("invalid_number");
    }
    for (const body of [{}, { number: 7805550123 }, { number: null }, { number: "7".repeat(41) }]) {
      const res = await alex.send("PUT", "/api/reminders/phone", body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await errorCode(res)).toBe("invalid_number");
    }
    expect(await h.db.select().from(phones)).toHaveLength(0);
    expect(await h.db.select().from(phoneCodesSent)).toHaveLength(0);
    expect(h.telnyx.state.calls).toBe(0);
  });

  it("makes every code equally likely, and keeps a code's leading zeros", async () => {
    const alex = await signedIn();
    // The first draw is too high to use fairly and must be thrown away, not folded
    // back into the range. The second is a small number.
    const draws = [0xffffffff, 42];
    const real = crypto.getRandomValues.bind(crypto);
    vi.spyOn(crypto, "getRandomValues").mockImplementation((box) => {
      // Only the draw for a code is played here. Anything else that asks for random
      // bytes while the request runs, such as the database connection, gets real ones.
      if (!(box instanceof Uint32Array) || box.length !== 1) return real(box);
      box[0] = draws.shift() ?? 7;
      return box;
    });
    expect((await givePhone(alex)).status).toBe(200);
    expect(draws).toHaveLength(0);
    expect(codeTextedTo()).toBe("000042");
  });

  it("needs a signed-in person who has agreed to the terms, on the app's own pages", async () => {
    const stranger = h.browser();
    expect((await givePhone(stranger)).status).toBe(401);
    expect((await enterCode(stranger, "123456")).status).toBe(401);
    expect((await stranger.send("DELETE", "/api/reminders/phone")).status).toBe(401);

    const newcomer = h.browser();
    await h.signIn(newcomer, ALEX);
    expect(await errorCode(await givePhone(newcomer))).toBe("agreement_required");
    expect(await errorCode(await enterCode(newcomer, "123456"))).toBe("agreement_required");
    expect(await errorCode(await newcomer.send("DELETE", "/api/reminders/phone"))).toBe(
      "agreement_required",
    );

    const alex = await signedIn();
    for (const [method, path, body] of [
      ["PUT", "/api/reminders/phone", { number: PHONE }],
      ["POST", "/api/reminders/phone/confirm", { code: "123456" }],
      ["DELETE", "/api/reminders/phone", undefined],
    ] as const) {
      for (const headers of [
        { "content-type": "application/json" },
        { "content-type": "application/json", origin: "https://evil.example" },
      ]) {
        const res = await alex.request(path, {
          method,
          headers,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        expect(await errorCode(res), `${method} ${path}`).toBe("cross_site_request");
      }
    }
    expect(await h.db.select().from(phones)).toHaveLength(0);
    expect(h.telnyx.state.calls).toBe(0);
  });

  it("is refused, with nothing stored or sent, until text messages are set up", async () => {
    const alex = await signedIn();
    const broken: Partial<Bindings>[] = [
      { TELNYX_API_KEY: "replace-me" },
      { TELNYX_API_KEY: "" },
      { TELNYX_API_KEY: "  " },
      { SMS_FROM: "replace-me" },
      { SMS_FROM: "" },
      // Not a number in the form texts are sent from.
      { SMS_FROM: "8335550100" },
      { TELNYX_PUBLIC_KEY: "replace-me" },
      { TELNYX_PUBLIC_KEY: "" },
      // Not 32 bytes, so no webhook could ever be checked against it.
      { TELNYX_PUBLIC_KEY: "AAAA" },
      { TELNYX_PUBLIC_KEY: "not base64!" },
      { POSTAL_ADDRESS: "replace-me" },
    ];
    // A copy of the app that was never given one of them at all.
    const { TELNYX_API_KEY: _, ...noKey } = h.env;
    const { SMS_FROM: _from, ...noNumber } = h.env;
    const { TELNYX_PUBLIC_KEY: _public, ...noPublicKey } = h.env;
    const missing = [noKey, noNumber as Bindings, noPublicKey as Bindings];
    for (const env of [...missing, ...broken.map((change) => ({ ...h.env, ...change }))]) {
      const why = JSON.stringify(env);
      const asked = (await (await elsewhere(alex, env, "GET", "/api/reminders")).json()) as Answer;
      expect(asked.sms, why).toEqual({
        number: null,
        confirmed: false,
        state: "not_set_up",
        from: null,
        postalAddress: null,
      });
      const res = await elsewhere(alex, env, "PUT", "/api/reminders/phone", { number: PHONE });
      expect(res.status, why).toBe(409);
      expect(await errorCode(res)).toBe("sms_unavailable");
    }
    expect(await h.db.select().from(phones)).toHaveLength(0);
    expect(h.telnyx.state.calls).toBe(0);
  });

  /** Everything about an answer that the person asking could tell apart. */
  const told = async (res: Response) => ({
    status: res.status,
    type: res.headers.get("content-type"),
    body: await res.json(),
  });

  it.each([
    ["has replied STOP", refusal("40300")],
    ["is not a valid number", refusal("40310")],
    ["is not in the right form", refusal("10016")],
    ["is not a valid number (10002)", refusal("10002")],
    ["cannot be reached", refusal("40001")],
    ["is a landline", refusal("40012")],
  ])(
    "answers as it does for a text that went when the phone %s, so nobody learns that about a phone",
    async (_, answer) => {
      const alex = await signedIn();
      // The same person, the same number: once with the text sent, once with it refused
      // for a reason that is about the phone.
      const went = await told(await givePhone(alex));
      expect(went.status).toBe(200);
      expect(h.telnyx.sent).toHaveLength(1);

      h.telnyx.state.refusals.push(answer);
      const refused = await told(await givePhone(alex));
      expect(refused).toEqual(went);
      expect(h.telnyx.sent).toHaveLength(1);
      expect(h.telnyx.state.calls).toBe(2);
      expect(JSON.stringify(refused.body)).not.toMatch(/START|STOP|blocked|could not/);

      // Stored as any number is, waiting for a code that will not come.
      expect((await read(alex)).sms).toMatchObject({
        number: PHONE,
        confirmed: false,
        state: "unconfirmed",
      });
      expect((await phoneRow())?.codeHash).toMatch(/^[0-9a-f]{64}$/);
      // The owner can still see it: the reason is logged, and nothing else is.
      const failed = logged.filter((line) => line.includes("reminders.phone_code_failed"));
      expect(failed.map((line) => (JSON.parse(line) as { reason: string }).reason)).toEqual([
        answer.code === "40300" ? "stopped_by_reply" : "undeliverable",
      ]);
      expect(logMentions(PHONE)).toBe(false);
    },
  );

  it("answers the same for a phone that replied STOP to us, whoever asks and whenever", async () => {
    const alex = await signedIn();
    const sam = await signedIn(SAM);
    h.telnyx.state.optedOut.add(PHONE);
    const blocked = await told(await givePhone(alex));
    const free = await told(await givePhone(sam, OTHER_PHONE));
    expect(h.telnyx.sent.map((text) => text.to)).toEqual([OTHER_PHONE]);
    // Apart from whose account it is and the number each asked about, the two answers
    // are one answer.
    expect(blocked.status).toBe(200);
    const alike = JSON.stringify(blocked)
      .replaceAll(PHONE, OTHER_PHONE)
      .replaceAll(ALEX.email, SAM.email);
    expect(JSON.parse(alike)).toEqual(free);
  });

  it("still counts a try that was refused because of the phone", async () => {
    const alex = await signedIn();
    for (let n = 0; n < PHONE_CODES_PER_HOUR; n++) {
      h.telnyx.state.refusals.push(refusal("40310"));
      expect((await givePhone(alex, phoneNumber(n))).status).toBe(200);
    }
    expect(h.telnyx.sent).toHaveLength(0);
    expect(await h.db.select().from(phoneCodesSent)).toHaveLength(PHONE_CODES_PER_HOUR);
    // The limit was reached by tries that sent nothing.
    const res = await givePhone(alex, phoneNumber(9));
    expect(res.status).toBe(429);
    expect(h.telnyx.state.calls).toBe(PHONE_CODES_PER_HOUR);
  });

  const OUR_FAULT =
    "We could not send the text just now. The problem is on our side, not with your number. Please try again later.";

  it.each<[string, Refusal | Trouble]>([
    ["our number is not verified", refusal("40329")],
    ["our key is wrong", refusal("10009")],
    ["the account is out of money", refusal("20100")],
    ["Telnyx says too many requests", refusal("10011")],
    ["Telnyx says too many requests, with no code", { status: 429 }],
    ["Telnyx has a fault", { status: 500 }],
    ["Telnyx cannot be reached", "down"],
    ["the answer is lost on the way back", "lost_dropped"],
    ["the answer is a fault after the text went", "lost_500"],
  ])(
    "says the fault is ours, and not the number's, when %s; the try still counts",
    async (_, answer) => {
      // Someone with a confirmed number and texts on, who gives another.
      const alex = await byText();
      h.telnyx.reset();
      if (typeof answer === "string") h.telnyx.state.trouble.push(answer);
      else h.telnyx.state.refusals.push(answer);

      const res = await givePhone(alex, OTHER_PHONE);
      expect(res.status).toBe(502);
      expect(await problem(res)).toEqual({ code: "sms_failed", message: OUR_FAULT });
      // Nothing in the words sends the person off to check a number that is fine, or
      // names the number our texts come from.
      expect(OUR_FAULT).not.toMatch(/check/i);
      expect(OUR_FAULT).not.toMatch(/[0-9]/);

      // The new number is stored all the same, in place of the old one, unconfirmed,
      // with texts off. The page relies on this to show the code step.
      const now = await read(alex);
      expect(now.sms).toMatchObject({
        number: OTHER_PHONE,
        confirmed: false,
        state: "unconfirmed",
      });
      expect(now.settings.sms).toEqual({ on: false, stopped: null });
      expect(await h.db.select().from(phoneCodesSent)).toHaveLength(2);
      expect(logged.some((line) => line.includes("reminders.phone_code_failed"))).toBe(true);
      expect(logMentions(OTHER_PHONE)).toBe(false);
    },
  );

  it("vouches for neither side when Telnyx gives a code the app does not know", async () => {
    const alex = await signedIn();
    h.telnyx.state.refusals.push(refusal("99999"));
    const res = await givePhone(alex);
    expect(res.status).toBe(502);
    expect(await problem(res)).toEqual({
      code: "sms_failed",
      message: "We could not send the text. Check the number, or try again later.",
    });
    expect((await read(alex)).sms).toMatchObject({ number: PHONE, state: "unconfirmed" });
  });

  it("says the fault is ours when no answer comes in time", async () => {
    const alex = await signedIn();
    // The ten seconds the app gives Telnyx for this text, shortened.
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, "timeout").mockImplementation(() => timeout(30));
    h.telnyx.state.trouble.push("silent");
    const res = await givePhone(alex);
    expect(res.status).toBe(502);
    expect(await problem(res)).toEqual({ code: "sms_failed", message: OUR_FAULT });
  });

  it("lets someone who has a number see it, keep texts on or remove it while texts are not set up", async () => {
    const alex = await byText();
    await waitingText();
    const env = { ...h.env, TELNYX_API_KEY: "replace-me" };

    const shown = (await (await elsewhere(alex, env, "GET", "/api/reminders")).json()) as Answer;
    expect(shown.sms).toEqual({
      number: PHONE,
      confirmed: true,
      state: "not_set_up",
      from: null,
      postalAddress: null,
    });
    expect(shown.settings.sms).toEqual({ on: true, stopped: null });

    // Texts were on already, so leaving them on is no new consent and is not refused.
    const kept = await elsewhere(alex, env, "PUT", "/api/reminders", TEXTS_ON_AGAIN);
    expect(kept.status).toBe(200);
    expect(((await kept.json()) as Answer).settings.sms.on).toBe(true);

    const removed = await elsewhere(alex, env, "DELETE", "/api/reminders/phone");
    expect(removed.status).toBe(200);
    const after = (await removed.json()) as Answer;
    expect(after.sms).toMatchObject({ number: null, confirmed: false, state: "not_set_up" });
    expect(after.settings.sms).toEqual({ on: false, stopped: null });
    expect(await h.db.select().from(phones)).toHaveLength(0);
    expect(await deliveries()).toHaveLength(0);
    expect(h.telnyx.state.calls).toBe(1);
  });

  it("belongs to one person only, though two people may share a phone", async () => {
    const alex = await signedIn();
    const sam = await signedIn(SAM);
    await confirmPhone(alex);
    expect((await read(sam)).sms).toMatchObject({ number: null, state: "no_phone" });

    // Sam gives the same number: Alex's stays confirmed, Sam's is not yet.
    expect((await givePhone(sam)).status).toBe(200);
    expect((await read(alex)).sms).toMatchObject({ number: PHONE, state: "ready" });
    expect((await read(sam)).sms).toMatchObject({ number: PHONE, state: "unconfirmed" });
    expect((await enterCode(sam, codeTextedTo())).status).toBe(200);
    expect(await h.db.select().from(phones)).toHaveLength(2);
  });
});

describe("the code that confirms a phone number", () => {
  it("confirms the number when it is right, and works once", async () => {
    const alex = await signedIn();
    await givePhone(alex);
    const code = codeTextedTo();
    const started = Date.now();

    const res = await enterCode(alex, code);
    expect(res.status).toBe(200);
    expect(((await res.json()) as Answer).sms).toMatchObject({
      number: PHONE,
      confirmed: true,
      state: "ready",
    });
    const row = await phoneRow();
    expect(row?.confirmedAt?.getTime()).toBeGreaterThanOrEqual(started - 1000);
    expect(row).toMatchObject({ codeHash: null, codeExpiresAt: null, codeTries: 0 });

    const again = await enterCode(alex, code);
    expect(again.status).toBe(409);
    expect(await errorCode(again)).toBe("code_expired");
    expect((await read(alex)).sms.state).toBe("ready");
  });

  it("is taken as people type it, and anything that is not 6 digits is turned away", async () => {
    const alex = await signedIn();
    await givePhone(alex);
    const code = codeTextedTo();
    for (const body of [
      { code: "12345" },
      { code: "1234567" },
      { code: "12345a" },
      { code: "" },
      { code: 123456 },
      {},
      { code: "1".repeat(41) },
    ]) {
      const res = await alex.send("POST", "/api/reminders/phone/confirm", body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(await errorCode(res)).toBe("invalid_request");
    }
    // None of those was a guess at the code, so none used up a try.
    expect((await phoneRow())?.codeTries).toBe(0);
    expect((await enterCode(alex, ` ${code.slice(0, 3)} ${code.slice(3)} `)).status).toBe(200);
  });

  it("counts wrong tries, and still takes the right code after four of them", async () => {
    const alex = await signedIn();
    await givePhone(alex);
    const code = codeTextedTo();
    for (let tries = 1; tries < PHONE_CODE_TRIES; tries++) {
      const res = await enterCode(alex, wrong(code));
      expect(res.status).toBe(400);
      expect(await errorCode(res)).toBe("wrong_code");
      expect((await phoneRow())?.codeTries).toBe(tries);
    }
    expect((await read(alex)).sms.state).toBe("unconfirmed");
    expect((await enterCode(alex, code)).status).toBe(200);
  });

  it("is destroyed by the fifth wrong try, so nobody can keep guessing", async () => {
    const alex = await signedIn();
    await givePhone(alex);
    const code = codeTextedTo();
    for (let tries = 1; tries < PHONE_CODE_TRIES; tries++) await enterCode(alex, wrong(code));

    const last = await enterCode(alex, wrong(code));
    expect(last.status).toBe(409);
    expect(await errorCode(last)).toBe("code_expired");
    expect(await phoneRow()).toMatchObject({ codeHash: null, codeExpiresAt: null });

    // Even the right code is no use now.
    const late = await enterCode(alex, code);
    expect(late.status).toBe(409);
    expect(await errorCode(late)).toBe("code_expired");
    expect((await read(alex)).sms.state).toBe("unconfirmed");

    // A new code starts again with all its tries.
    await givePhone(alex);
    expect((await phoneRow())?.codeTries).toBe(0);
    expect((await enterCode(alex, codeTextedTo())).status).toBe(200);
  });

  it("stops working after ten minutes", async () => {
    const alex = await signedIn();
    await givePhone(alex);
    await h.db.update(phones).set({ codeExpiresAt: new Date(Date.now() - 1000) });
    const res = await enterCode(alex, codeTextedTo());
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe("code_expired");
    expect((await read(alex)).sms.state).toBe("unconfirmed");
  });

  it("is refused when none was asked for", async () => {
    const alex = await signedIn();
    const res = await enterCode(alex, "123456");
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe("code_expired");
  });

  it("is replaced by a new one when the number is given again", async () => {
    const alex = await signedIn();
    await givePhone(alex);
    const first = codeTextedTo();
    await enterCode(alex, wrong(first));
    await givePhone(alex);
    const second = codeTextedTo();
    expect(h.telnyx.sent).toHaveLength(2);
    expect((await phoneRow())?.codeTries).toBe(0);

    // (One time in a million the two codes are the same, and there is nothing to tell.)
    if (first !== second) {
      const old = await enterCode(alex, first);
      expect(old.status).toBe(400);
      expect(await errorCode(old)).toBe("wrong_code");
    }
    expect((await enterCode(alex, second)).status).toBe(200);
  });

  it("is good only for the person and the number it was made for", async () => {
    const alex = await signedIn();
    const sam = await signedIn(SAM);
    await givePhone(alex);
    const alexCode = codeTextedTo();
    await givePhone(sam);
    const samCode = codeTextedTo();

    // Sam's stored code put in Alex's row, as someone with a way into the database
    // might: Sam's code still does not confirm Alex's number.
    const samRow = await phoneRow(SAM);
    await h.db
      .update(phones)
      .set({ codeHash: samRow?.codeHash ?? null })
      .where(eq(phones.userId, await userId()));
    expect(await errorCode(await enterCode(alex, samCode))).toBe("wrong_code");

    // And a code made for one number does not confirm another.
    await h.db
      .update(phones)
      .set({ number: OTHER_PHONE })
      .where(eq(phones.userId, await userId(SAM)));
    expect(await errorCode(await enterCode(sam, samCode))).toBe("wrong_code");
    expect(alexCode).toMatch(/^[0-9]{6}$/);
  });

  it("is checked against the stored hash, not merely for its shape", async () => {
    const alex = await signedIn();
    await givePhone(alex);
    const code = codeTextedTo();
    // The stored hash damaged by one character: the right code no longer matches.
    const row = await phoneRow();
    const hash = row?.codeHash ?? "";
    await h.db
      .update(phones)
      .set({ codeHash: `${hash.slice(0, -1)}${hash.endsWith("0") ? "1" : "0"}` });
    expect(await errorCode(await enterCode(alex, code))).toBe("wrong_code");
  });
});

describe("how many codes can be sent", () => {
  it("is three an hour for one person", async () => {
    const alex = await signedIn();
    for (let n = 0; n < PHONE_CODES_PER_HOUR; n++) {
      expect((await givePhone(alex, phoneNumber(n))).status).toBe(200);
    }
    const before = await phoneRow();

    const res = await givePhone(alex, phoneNumber(50));
    expect(res.status).toBe(429);
    expect(await errorCode(res)).toBe("too_many_codes");
    // Nothing was sent, and nothing changed: the code already out still works.
    expect(h.telnyx.sent).toHaveLength(PHONE_CODES_PER_HOUR);
    expect(await phoneRow()).toEqual(before);
    expect((await enterCode(alex, codeTextedTo(phoneNumber(2)))).status).toBe(200);

    // Not quite an hour later it is still refused; just over the hour it is not.
    await minutesPass(59);
    expect((await givePhone(alex, phoneNumber(51))).status).toBe(429);
    await minutesPass(2);
    expect((await givePhone(alex, phoneNumber(52))).status).toBe(200);
  });

  it("is six a day for one person", async () => {
    const alex = await signedIn();
    for (let n = 0; n < PHONE_CODES_PER_DAY; n++) {
      if (n > 0 && n % PHONE_CODES_PER_HOUR === 0) await minutesPass(61);
      expect((await givePhone(alex, phoneNumber(n))).status, String(n)).toBe(200);
    }
    // Hours later, with this hour's allowance untouched, the day's is used up.
    await minutesPass(120);
    const res = await givePhone(alex, phoneNumber(50));
    expect(res.status).toBe(429);
    expect(await errorCode(res)).toBe("too_many_codes");
    expect(h.telnyx.sent).toHaveLength(PHONE_CODES_PER_DAY);

    // A day after the first ones, and not a minute sooner, there is room again.
    await minutesPass(24 * 60 - 182);
    expect((await givePhone(alex, phoneNumber(51))).status).toBe(429);
    await minutesPass(2);
    expect((await givePhone(alex, phoneNumber(52))).status).toBe(200);
  });

  it("is three a day to any one number, whoever asks", async () => {
    const alex = await signedIn();
    const sam = await signedIn(SAM);
    const kim = await signedIn(KIM);
    expect((await givePhone(alex)).status).toBe(200);
    expect((await givePhone(alex)).status).toBe(200);
    expect((await givePhone(sam)).status).toBe(200);
    expect(PHONE_CODES_PER_NUMBER_PER_DAY).toBe(3);

    // Kim has asked for nothing yet, and is refused: that phone has had its three.
    const res = await givePhone(kim);
    expect(res.status).toBe(429);
    expect(await errorCode(res)).toBe("too_many_codes");
    expect(await phoneRow(KIM)).toBeUndefined();
    expect((await givePhone(sam)).status).toBe(429);
    expect(h.telnyx.sent.filter((text) => text.to === PHONE)).toHaveLength(3);

    // Another number is not affected.
    expect((await givePhone(kim, OTHER_PHONE)).status).toBe(200);

    // The hour passing does not help. The day passing does.
    await minutesPass(61);
    expect((await givePhone(kim)).status).toBe(429);
    await minutesPass(24 * 60 - 60);
    expect((await givePhone(kim)).status).toBe(200);
  });

  it("holds when several people ask for the same number at the same moment", async () => {
    const people = [await signedIn(), await signedIn(SAM), await signedIn(KIM)];
    people.push(await signedIn({ sub: "auth0|lee", email: "lee@example.com" }));
    people.push(await signedIn({ sub: "auth0|pat", email: "pat@example.com" }));
    const answers = await Promise.all(people.map((person) => givePhone(person)));
    expect(answers.map((res) => res.status).sort()).toEqual([200, 200, 200, 429, 429]);
    expect(h.telnyx.sent).toHaveLength(PHONE_CODES_PER_NUMBER_PER_DAY);
  });

  it("holds when one person asks many times at the same moment", async () => {
    const alex = await signedIn();
    const answers = await Promise.all(
      Array.from({ length: 6 }, (_, n) => givePhone(alex, phoneNumber(n))),
    );
    expect(answers.filter((res) => res.status === 200)).toHaveLength(PHONE_CODES_PER_HOUR);
    expect(answers.filter((res) => res.status === 429)).toHaveLength(6 - PHONE_CODES_PER_HOUR);
    expect(h.telnyx.sent).toHaveLength(PHONE_CODES_PER_HOUR);
  });

  it("cannot be started afresh by removing the number and giving it again", async () => {
    const alex = await signedIn();
    for (let n = 0; n < PHONE_CODES_PER_HOUR; n++) {
      expect((await givePhone(alex, phoneNumber(n))).status).toBe(200);
      expect((await alex.send("DELETE", "/api/reminders/phone")).status).toBe(200);
    }
    expect((await givePhone(alex, phoneNumber(50))).status).toBe(429);
    expect(h.telnyx.sent).toHaveLength(PHONE_CODES_PER_HOUR);

    // The number itself is gone all the same: what is kept for the limits is not it.
    expect(await phoneRow()).toBeUndefined();
    expect((await read(alex)).sms).toMatchObject({ number: null, state: "no_phone" });
  });

  it("goes on counting what one number was sent after the number is removed or replaced", async () => {
    const alex = await signedIn();
    const sam = await signedIn(SAM);
    const kim = await signedIn(KIM);
    // Two people each have a code sent to the same phone and then take the number
    // off their account: one by removing it, one by giving another.
    expect((await givePhone(alex)).status).toBe(200);
    expect((await alex.send("DELETE", "/api/reminders/phone")).status).toBe(200);
    expect((await givePhone(sam)).status).toBe(200);
    expect((await givePhone(sam, OTHER_PHONE)).status).toBe(200);
    expect((await givePhone(kim)).status).toBe(200);

    // That phone has had its three, though only Kim's account still names it.
    expect((await h.db.select().from(phones)).filter((row) => row.number === PHONE)).toHaveLength(
      1,
    );
    for (const person of [alex, sam, kim]) {
      const res = await givePhone(person);
      expect(res.status).toBe(429);
      expect(await errorCode(res)).toBe("too_many_codes");
    }
    expect(h.telnyx.sent.filter((text) => text.to === PHONE)).toHaveLength(3);
  });

  it("counts against a number only what was sent to that number", async () => {
    const alex = await signedIn();
    // Two slips of the finger, then the right number: that phone has had one code.
    expect((await givePhone(alex, phoneNumber(1))).status).toBe(200);
    expect((await givePhone(alex, phoneNumber(2))).status).toBe(200);
    expect((await givePhone(alex)).status).toBe(200);
    await minutesPass(61);
    expect((await givePhone(alex)).status).toBe(200);
    // And someone who shares the phone can still have the third.
    const sam = await signedIn(SAM);
    expect((await givePhone(sam)).status).toBe(200);
    expect((await givePhone(sam)).status).toBe(429);
  });

  it("keeps the record of what was sent as times and a keyed hash, never the number", async () => {
    const alex = await signedIn();
    const sam = await signedIn(SAM);
    await givePhone(alex);
    await givePhone(sam);
    await givePhone(alex, OTHER_PHONE);
    const rows = await h.db.select().from(phoneCodesSent).orderBy(phoneCodesSent.sentAt);
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row.numberKey).toMatch(/^[0-9a-f]{64}$/);
    // The same for the same number whoever asked, and different for another number.
    expect(rows[0]?.numberKey).toBe(rows[1]?.numberKey);
    expect(rows[2]?.numberKey).not.toBe(rows[0]?.numberKey);
    for (const digits of [PHONE, PHONE.slice(2), OTHER_PHONE, OTHER_PHONE.slice(2)]) {
      expect(JSON.stringify(rows)).not.toContain(digits);
    }
  });
});

describe("removing or replacing a phone number", () => {
  it("removes the number, switches texts off and drops a text still waiting to go", async () => {
    const alex = await byText();
    const sam = await byText(SAM, OTHER_PHONE);
    await waitingText();
    await waitingText(SAM);

    const res = await alex.send("DELETE", "/api/reminders/phone");
    expect(res.status).toBe(200);
    const answer = (await res.json()) as Answer;
    expect(answer.sms).toMatchObject({ number: null, confirmed: false, state: "no_phone" });
    expect(answer.settings.sms).toEqual({ on: false, stopped: null });
    // The times are untouched.
    expect(answer.settings.morning).toEqual({ on: true, at: "07:30" });

    expect((await deliveries()).map((d) => d.userId)).toEqual([await userId(SAM)]);
    expect((await read(sam)).settings.sms.on).toBe(true);
    expect((await read(sam)).sms.state).toBe("ready");

    // Switching texts back on needs a number again.
    expect(await errorCode(await alex.send("PUT", "/api/reminders", MORNING_BY_TEXT))).toBe(
      "sms_unavailable",
    );
    // Removing what is not there is not a mistake.
    expect((await alex.send("DELETE", "/api/reminders/phone")).status).toBe(200);
  });

  it("leaves a waiting email, and the record of texts already sent, alone", async () => {
    const ways: [string, (alex: Browser) => Promise<Response>][] = [
      ["removing the number", (alex) => alex.send("DELETE", "/api/reminders/phone")],
      ["giving another number", (alex) => givePhone(alex, OTHER_PHONE)],
      ["a reply of STOP", () => signedHook(h.telnyx.received(PHONE, "STOP", "STOP"))],
    ];
    for (const [way, act] of ways) {
      await h.reset();
      const alex = await byText(ALEX, PHONE, BY_BOTH);
      const yesterday = new Date(Date.now() - 24 * 60 * MINUTE);
      const [sentBefore] = await h.db
        .insert(reminderDeliveries)
        .values({
          userId: await userId(),
          kind: "morning",
          day: wallTime(yesterday, ZONE).day,
          channel: "sms",
          dueAt: yesterday,
          status: "sent",
        })
        .returning();
      const text = await waitingText();
      await h.db
        .update(reminderDeliveries)
        .set({ id: sql`uuidv7()`, channel: "email" })
        .where(eq(reminderDeliveries.id, text.id));
      await waitingText();

      expect((await act(alex)).status, way).toBe(200);
      expect((await deliveries()).map((d) => `${d.channel} ${d.status}`).sort(), way).toEqual([
        "email queued",
        "sms sent",
      ]);
      expect((await deliveries()).some((d) => d.id === sentBefore?.id)).toBe(true);
    }
  });

  it("deletes the row outright, at once", async () => {
    const alex = await byText();
    await byText(SAM, OTHER_PHONE);
    await alex.send("DELETE", "/api/reminders/phone");
    expect((await h.db.select().from(phones)).map((row) => row.number)).toEqual([OTHER_PHONE]);
  });

  it("forgets what was kept for the limits once a day has passed", async () => {
    const alex = await byText();
    const sam = await byText(SAM, OTHER_PHONE);
    await alex.send("DELETE", "/api/reminders/phone");
    expect(await h.db.select().from(phoneCodesSent)).toHaveLength(2);

    await minutesPass(24 * 60 - 1);
    await runScheduled(h.env, { cron: HOUSEKEEPING_CRON, fetch: h.auth0.fetch });
    expect(await h.db.select().from(phoneCodesSent)).toHaveLength(2);

    await givePhone(alex);
    await minutesPass(2);
    await runScheduled(h.env, { cron: HOUSEKEEPING_CRON, fetch: h.auth0.fetch });
    // Only the one sent two minutes ago is left.
    expect(await h.db.select().from(phoneCodesSent)).toMatchObject([{ userId: await userId() }]);
    // A number in use stays, however long ago its code was sent.
    expect((await h.db.select().from(phones)).map((row) => row.number).sort()).toEqual(
      [OTHER_PHONE, PHONE].sort(),
    );
    expect((await read(sam)).sms.state).toBe("ready");
    const forgotten = logged
      .filter((line) => line.includes("scheduled.phone_code_records_forgotten"))
      .map((line) => (JSON.parse(line) as { count: number }).count);
    expect(forgotten).toEqual([0, 2]);
  });

  it("starts again unconfirmed, with texts off, when another number is given", async () => {
    const alex = await byText();
    await waitingText();
    const old = codeTextedTo(PHONE);

    const res = await givePhone(alex, OTHER_PHONE);
    const answer = (await res.json()) as Answer;
    expect(answer.sms).toMatchObject({ number: OTHER_PHONE, confirmed: false });
    expect(answer.settings.sms).toEqual({ on: false, stopped: null });
    expect(await deliveries()).toHaveLength(0);
    expect((await phoneRow())?.confirmedAt).toBeNull();

    // The code that confirmed the old number is no use for the new one.
    const code = codeTextedTo(OTHER_PHONE);
    if (old !== code) expect(await errorCode(await enterCode(alex, old))).toBe("wrong_code");
    expect((await enterCode(alex, code)).status).toBe(200);
    // Confirming a number does not switch texts on: that takes agreeing again.
    expect((await read(alex)).settings.sms.on).toBe(false);
    expect(await errorCode(await alex.send("PUT", "/api/reminders", TEXTS_ON_AGAIN))).toBe(
      "sms_agreement_needed",
    );
  });

  it("drops a notice about the old number when another number is given", async () => {
    const alex = await byText();
    await h.db.update(reminderSettings).set({ smsOn: false, smsStopped: "undeliverable" });
    const res = await givePhone(alex, OTHER_PHONE);
    expect(((await res.json()) as Answer).settings.sms).toEqual({ on: false, stopped: null });
  });

  it("starts again unconfirmed when the same number is given again, keeping any notice", async () => {
    const alex = await byText();
    await h.db.update(reminderSettings).set({ smsOn: false, smsStopped: "reply" });
    const res = await givePhone(alex);
    const answer = (await res.json()) as Answer;
    expect(answer.sms).toMatchObject({ number: PHONE, confirmed: false, state: "unconfirmed" });
    // Still true of this number: the phone has to text START first.
    expect(answer.settings.sms).toEqual({ on: false, stopped: "reply" });
  });
});

describe("switching text-message reminders on", () => {
  it("needs a phone number, and a confirmed one", async () => {
    const alex = await signedIn();
    const none = await alex.send("PUT", "/api/reminders", MORNING_BY_TEXT);
    expect(none.status).toBe(409);
    expect(await problem(none)).toMatchObject({ code: "sms_unavailable" });

    await givePhone(alex);
    const unconfirmed = await alex.send("PUT", "/api/reminders", MORNING_BY_TEXT);
    expect(unconfirmed.status).toBe(409);
    const { code, message } = await problem(unconfirmed);
    expect(code).toBe("sms_unavailable");
    expect(message).toContain("confirmed");
    // Nothing is half-saved: not the times either.
    expect(await h.db.select().from(reminderSettings)).toHaveLength(0);
    expect(await h.db.select().from(reminders)).toHaveLength(0);

    // The times can still be saved with texts left off.
    await save(alex, TEXTS_OFF);
    await enterCode(alex, codeTextedTo());
    expect((await save(alex)).settings.sms).toEqual({ on: true, stopped: null });
  });

  it("needs the person to have been shown the current wording", async () => {
    const alex = await signedIn();
    await confirmPhone(alex);
    for (const agreedTo of [undefined, "2020-01-01", ""]) {
      const res = await alex.send("PUT", "/api/reminders", {
        ...MORNING_BY_TEXT,
        sms: { on: true, number: PHONE, ...(agreedTo === undefined ? {} : { agreedTo }) },
      });
      expect(res.status).toBe(409);
      // A code of its own, so the page need not read the words to know which route
      // is meant.
      expect(await problem(res)).toEqual({
        code: "sms_agreement_needed",
        message: "Read how text message reminders work and agree before switching them on.",
      });
    }
    expect(await h.db.select().from(reminderSettings)).toHaveLength(0);

    // Agreeing to the email wording is not agreeing to the text-message wording.
    const emailOnly = await alex.send("PUT", "/api/reminders", {
      ...BY_BOTH,
      sms: { on: true, agreedTo: undefined },
    });
    expect(await errorCode(emailOnly)).toBe("sms_agreement_needed");
    const textOnly = await alex.send("PUT", "/api/reminders", {
      ...BY_BOTH,
      email: { on: true },
    });
    expect(await problem(textOnly)).toEqual({
      code: "agreement_needed",
      message: "Read how email reminders work and agree before switching them on.",
    });
    expect(await h.db.select().from(reminderSettings)).toHaveLength(0);
  });

  it("needs the agreement to name the number that is confirmed now", async () => {
    const CHANGED = {
      code: "sms_number_changed",
      message:
        "Your mobile number has changed. Read how text message reminders work again and agree.",
    };
    const alex = await signedIn();
    // One number confirmed, and its wording read in a page that stays open. Then
    // another number is given and confirmed somewhere else.
    await confirmPhone(alex);
    await confirmPhone(alex, OTHER_PHONE);

    // The open page agrees, to wording that named the first number.
    const stale = await alex.send("PUT", "/api/reminders", MORNING_BY_TEXT);
    expect(stale.status).toBe(409);
    expect(await problem(stale)).toEqual(CHANGED);
    // Nothing is half-saved: not the times, and no record of an agreement.
    expect(await h.db.select().from(reminderSettings)).toHaveLength(0);
    expect(await h.db.select().from(reminders)).toHaveLength(0);

    // An agreement that names no number at all is no better, nor is one that names
    // the right number in another form than the server gave it.
    for (const number of [undefined, "", "416-555-0188", OTHER_PHONE.slice(1)]) {
      const res = await alex.send("PUT", "/api/reminders", {
        ...MORNING_BY_TEXT,
        sms: {
          on: true,
          agreedTo: SMS_AGREEMENT_VERSION,
          ...(number === undefined ? {} : { number }),
        },
      });
      expect(res.status, String(number)).toBe(409);
      expect(await problem(res)).toEqual(CHANGED);
    }
    // Old wording is still the first thing wrong, whatever number it names.
    const oldWording = await alex.send("PUT", "/api/reminders", {
      ...MORNING_BY_TEXT,
      sms: { on: true, agreedTo: "2020-01-01", number: PHONE },
    });
    expect(await errorCode(oldWording)).toBe("sms_agreement_needed");
    expect(await h.db.select().from(reminderSettings)).toHaveLength(0);

    // Naming the number that is confirmed now, it is saved.
    const saved = await save(alex, namingNumber(MORNING_BY_TEXT, OTHER_PHONE));
    expect(saved.settings.sms).toEqual({ on: true, stopped: null });
    expect(await settingsRow()).toMatchObject({ smsOn: true, smsAgreedTo: SMS_AGREEMENT_VERSION });

    // Only switching on is agreeing. Leaving texts on, or switching them off, names
    // no number, and one that is named then is not looked at.
    await save(alex, TEXTS_ON_AGAIN);
    await save(alex, { ...MORNING_BY_TEXT, sms: { on: true, number: PHONE } });
    await save(alex, { ...MORNING_BY_TEXT, sms: { on: false, number: PHONE } });
    expect((await read(alex)).settings.sms.on).toBe(false);

    // What is sent must still be the right shape.
    for (const number of [7805550123, null, "7".repeat(41)]) {
      const res = await alex.send("PUT", "/api/reminders", {
        ...MORNING_BY_TEXT,
        sms: { on: true, agreedTo: SMS_AGREEMENT_VERSION, number },
      });
      expect(res.status, String(number)).toBe(400);
    }
  });

  it("needs text messages to be set up", async () => {
    const alex = await signedIn();
    await confirmPhone(alex);
    const env = { ...h.env, TELNYX_API_KEY: "replace-me" };
    const res = await elsewhere(alex, env, "PUT", "/api/reminders", MORNING_BY_TEXT);
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe("sms_unavailable");
    expect(await h.db.select().from(reminderSettings)).toHaveLength(0);
    // Email is its own matter, and can still be switched on there.
    const email = await elsewhere(alex, env, "PUT", "/api/reminders", {
      ...BY_BOTH,
      sms: { on: false },
    });
    expect(email.status).toBe(200);
  });

  it("records when it was agreed to, once, until it is switched off and on again", async () => {
    const alex = await signedIn();
    await confirmPhone(alex);
    const started = Date.now();
    await save(alex);
    const first = await settingsRow();
    expect(first?.smsAgreedTo).toBe(SMS_AGREEMENT_VERSION);
    expect(first?.smsAgreedAt?.getTime()).toBeGreaterThanOrEqual(started - 1000);
    // Email was not agreed to by this, and has no record.
    expect(first).toMatchObject({ emailOn: false, emailAgreedAt: null, emailAgreedTo: null });

    // Left on: no need to agree again, and the record does not move.
    await save(alex, { ...MORNING_BY_TEXT, sms: { on: true } });
    const still = await settingsRow();
    expect(still?.smsOn).toBe(true);
    expect(still?.smsAgreedAt).toEqual(first?.smsAgreedAt);

    // Off, then on: agreeing is needed again and is recorded afresh.
    await save(alex, TEXTS_OFF);
    expect((await read(alex)).settings.sms.on).toBe(false);
    const again = await alex.send("PUT", "/api/reminders", {
      ...MORNING_BY_TEXT,
      sms: { on: true },
    });
    expect(await errorCode(again)).toBe("sms_agreement_needed");
    await new Promise((resolve) => setTimeout(resolve, 5));
    await save(alex);
    const second = await settingsRow();
    expect(second?.smsAgreedAt?.getTime()).toBeGreaterThan(first?.smsAgreedAt?.getTime() ?? 0);
  });

  it("cannot be on in the database without the record of agreement", async () => {
    const alex = await signedIn();
    await save(alex, TEXTS_OFF);
    await expect(h.db.update(reminderSettings).set({ smsOn: true })).rejects.toThrow();
    await expect(
      h.db.update(reminderSettings).set({ smsOn: true, smsAgreedAt: new Date() }),
    ).rejects.toThrow();
    await expect(h.db.update(reminderSettings).set({ smsStopped: "link" })).rejects.toThrow();
    // Nor can anything but a Canadian or US number, in its one form, be stored.
    for (const number of ["7805550123", "+44207946095", "+1780555012", "+10805550123"]) {
      await expect(
        h.db.insert(phones).values({ userId: await userId(), number }),
        number,
      ).rejects.toThrow();
    }
  });

  it("is left as it is by a save that says nothing about text messages", async () => {
    // A page loaded before text messages existed sends only the times and email.
    const { sms: _, ...oldPage } = BY_BOTH;
    const alex = await byText();
    const before = await settingsRow();
    await waitingText();

    const saved = await save(alex, oldPage);
    expect(saved.settings.sms).toEqual({ on: true, stopped: null });
    expect(saved.settings.email.on).toBe(true);
    expect(await settingsRow()).toMatchObject({
      smsOn: true,
      smsAgreedAt: before?.smsAgreedAt,
      smsAgreedTo: SMS_AGREEMENT_VERSION,
    });
    expect(await deliveries()).toHaveLength(1);

    // Off stays off as well, and so does the reason it went off.
    await h.db.update(reminderSettings).set({ smsOn: false, smsStopped: "reply" });
    expect((await save(alex, oldPage)).settings.sms).toEqual({ on: false, stopped: "reply" });

    // For someone who has never saved anything, texts start off.
    const sam = await signedIn(SAM);
    expect((await save(sam, { ...oldPage, email: { on: false } })).settings.sms).toEqual({
      on: false,
      stopped: null,
    });
    // What is sent must still be the right shape.
    for (const sms of [{ on: "true" }, { agreedTo: SMS_AGREEMENT_VERSION }, null, true]) {
      const res = await alex.send("PUT", "/api/reminders", { ...oldPage, sms });
      expect(res.status, JSON.stringify(sms)).toBe(400);
    }
  });

  it("is each route's own switch: email, texts, both or neither", async () => {
    const alex = await signedIn();
    await confirmPhone(alex);
    for (const [email, sms] of [
      [true, true],
      [true, false],
      [false, true],
      [false, false],
    ]) {
      const saved = await save(alex, {
        ...MORNING_BY_TEXT,
        email: { on: email, agreedTo: EMAIL_AGREEMENT_VERSION },
        sms: { on: sms, agreedTo: SMS_AGREEMENT_VERSION, number: PHONE },
      });
      expect(saved.settings.email.on).toBe(email);
      expect(saved.settings.sms.on).toBe(sms);
      expect((await read(alex)).settings).toEqual(saved.settings);
    }
  });

  it("tells the person everything the law and the phone companies ask for", () => {
    const wording = smsAgreement(PHONE, SMS_FROM, POSTAL_ADDRESS).join("\n");
    for (const part of [
      SENDER_NAME,
      PHONE,
      SMS_FROM,
      "up to two texts a day",
      "Message and data rates may apply",
      "lock screen",
      "never includes anything you wrote",
      "switch this off here",
      "reply STOP",
      "HELP",
      POSTAL_ADDRESS,
      PRIVACY_CONTACT_EMAIL,
    ]) {
      expect(wording, part).toContain(part);
    }
  });
});

describe("the reminder job, by text message", () => {
  it("sends one text when a reminder comes due, with exactly these words", async () => {
    await byText();
    h.telnyx.reset();
    const due = await dueAt();

    await runAt(after(due, 1));

    const [delivery] = await deliveries();
    expect(delivery).toMatchObject({
      userId: await userId(),
      kind: "morning",
      day: wallTime(due, ZONE).day,
      channel: "sms",
      dueAt: due,
      status: "sent",
      reason: null,
      attempts: 1,
    });
    expect(h.telnyx.sent).toEqual([
      {
        id: expect.any(String),
        from: SMS_FROM,
        to: PHONE,
        text: `Kindred Coach: your morning check-in is ready. ${APP_ORIGIN}/morning Reply STOP to stop.`,
        // The delivery's own id is what stops Telnyx sending it twice.
        key: delivery?.id,
        parts: 1,
      },
    ]);
    expect(h.email.state.calls).toBe(0);

    // Run again, and again five minutes later: nothing more.
    await runAt(after(due, 1));
    await runAt(after(due, 6));
    expect(h.telnyx.state.calls).toBe(1);
    expect(await deliveries()).toHaveLength(1);
  });

  it("sends the evening one with its own words and link", async () => {
    await byText(ALEX, PHONE, {
      ...MORNING_BY_TEXT,
      morning: { on: false, at: "08:00" },
      evening: { on: true, at: "21:00" },
    });
    h.telnyx.reset();
    await runAt(after(await dueAt("evening"), 0));
    expect(h.telnyx.sent.map((text) => text.text)).toEqual([
      `Kindred Coach: your evening reflection is ready. ${APP_ORIGIN}/evening Reply STOP to stop.`,
    ]);
  });

  it("sends one email and one text to someone with both on", async () => {
    await byText(ALEX, PHONE, BY_BOTH);
    h.telnyx.reset();
    const due = await dueAt();
    await Promise.all([runAt(after(due, 1)), runAt(after(due, 1)), runAt(after(due, 1))]);
    await runAt(after(due, 6));

    expect(h.email.sent.map((message) => message.to)).toEqual([ALEX.email]);
    expect(h.telnyx.sent.map((text) => text.to)).toEqual([PHONE]);
    expect((await deliveries()).map((d) => `${d.channel} ${d.status}`)).toEqual([
      "email sent",
      "sms sent",
    ]);
  });

  it("sends nothing by a route that is off", async () => {
    const alex = await byText(ALEX, PHONE, BY_BOTH);
    await save(alex, { ...BY_BOTH, sms: { on: false } });
    h.telnyx.reset();
    await runAt(after(await dueAt(), 1));
    expect(h.telnyx.state.calls).toBe(0);
    expect((await deliveries()).map((d) => d.channel)).toEqual(["email"]);
  });

  it("stays quiet when that day's check-in is already done", async () => {
    await byText(ALEX, PHONE, BY_BOTH);
    h.telnyx.reset();
    const due = await dueAt();
    await h.db
      .insert(morningCheckIns)
      .values({ userId: await userId(), day: wallTime(due, ZONE).day, mentalLoad: "clear" });
    await runAt(after(due, 1));
    expect(h.telnyx.state.calls).toBe(0);
    expect(h.email.state.calls).toBe(0);
    expect(await deliveries()).toMatchObject([
      { channel: "email", status: "skipped", reason: "already_done" },
      { channel: "sms", status: "skipped", reason: "already_done" },
    ]);
  });

  it("checks again at the last moment that the person still wants and can get it", async () => {
    const changes: [string, () => Promise<unknown>][] = [
      ["channel_off", async () => h.db.update(reminderSettings).set({ smsOn: false })],
      ["no_number", async () => h.db.update(phones).set({ confirmedAt: null })],
      ["no_number", async () => h.db.delete(phones)],
      ["not_agreed", async () => h.db.update(users).set({ consentVersion: null })],
      ["reminder_off", async () => h.db.update(reminders).set({ on: false, nextAt: null })],
    ];
    for (const [reason, change] of changes) {
      await h.reset();
      // Email is on as well, so that it cannot be what keeps the text from going.
      await byText(ALEX, PHONE, BY_BOTH);
      h.telnyx.reset();
      const due = await dueAt();
      await waitingText(ALEX, due);
      await change();
      await runAt(after(due, 1));
      expect(h.telnyx.state.calls, reason).toBe(0);
      const text = (await deliveries()).filter((d) => d.channel === "sms");
      expect(text, reason).toMatchObject([{ status: "skipped", reason }]);
    }
  });

  it("is not kept from going by email being off, or by the lack of an email address", async () => {
    const alex = await signedIn({ sub: "auth0|nameless" });
    await confirmPhone(alex);
    await save(alex);
    h.telnyx.reset();
    await runAt(after(await dueAt("morning", { ...ALEX, sub: "auth0|nameless" }), 1));
    expect(h.telnyx.sent).toHaveLength(1);
  });

  it("fails plainly, without trying anyone, if text messages stop being set up", async () => {
    await byText(ALEX, PHONE, BY_BOTH);
    await byText(SAM, OTHER_PHONE, BY_BOTH);
    h.telnyx.reset();
    const due = await dueAt();
    await runAt(after(due, 1), { ...h.env, SMS_FROM: "replace-me" });
    expect(h.telnyx.state.calls).toBe(0);
    // Email is set up, and went to both.
    expect(h.email.sent).toHaveLength(2);
    const texts = (await deliveries()).filter((d) => d.channel === "sms");
    expect(texts.map((d) => `${d.status} ${d.reason}`).sort()).toEqual([
      "failed not_set_up",
      "queued null",
    ]);
  });

  it("never sends the same text twice, however often or however closely it runs", async () => {
    await byText();
    await byText(SAM, OTHER_PHONE);
    h.telnyx.reset();
    const now = after(await dueAt(), 2);
    await Promise.all([runAt(now), runAt(now), runAt(now)]);
    await runAt(now);
    await runAt(after(now, 5));
    expect(h.telnyx.sent.map((text) => text.to).sort()).toEqual([OTHER_PHONE, PHONE].sort());
    expect(await deliveries()).toHaveLength(2);
  });

  const CHANGES = [
    { ...MORNING_BY_TEXT, morning: { on: true, at: "08:30" } },
    { ...MORNING_BY_TEXT, morning: { on: false, at: "07:30" } },
    { ...MORNING_BY_TEXT, timeZone: "America/St_Johns" },
  ];

  it("drops a text still waiting to go when its time is changed or it is switched off", async () => {
    for (const change of CHANGES) {
      await h.reset();
      const alex = await byText();
      h.telnyx.reset();
      const due = await dueAt();
      // Planned and waiting. It has not been tried, or has only been turned away by a
      // refusal of everything, which is a plain "no": Telnyx has certainly not sent it.
      h.telnyx.state.refusals.push(refusal("20100"));
      await runAt(after(due, 1));
      expect(await deliveries()).toMatchObject([
        { channel: "sms", status: "queued", reason: "sender_funds", attempts: 0 },
      ]);

      await save(alex, { ...change, sms: { on: true } });
      expect(await deliveries()).toHaveLength(0);
      await runAt(after(due, 6));
      expect(h.telnyx.sent, JSON.stringify(change.morning)).toHaveLength(0);
    }
  });

  it("keeps the record of a text that may already have gone when its time is changed or it is switched off", async () => {
    for (const change of CHANGES) {
      await h.reset();
      const alex = await byText(ALEX, PHONE, BY_BOTH);
      h.telnyx.reset();
      const due = await dueAt();
      // Telnyx took the text and sent it, and the app never heard so. The email was
      // plainly refused for now, so nothing of it has gone.
      h.telnyx.state.trouble.push("lost_500");
      h.email.state.failures.push("E_RATE_LIMIT_EXCEEDED");
      await runAt(after(due, 1));
      expect(await deliveries()).toMatchObject([
        { channel: "email", status: "queued", attempts: 1 },
        { channel: "sms", status: "queued", reason: "sender_error", attempts: 1 },
      ]);

      await save(alex, { ...change, email: { on: true }, sms: { on: true } });
      // The text is not asked again, and its row stays: that is what keeps the day
      // from being given a second one. The email is simply dropped, as before.
      const [kept, ...others] = await deliveries();
      expect(others, JSON.stringify(change)).toEqual([]);
      expect(kept).toMatchObject({
        channel: "sms",
        day: wallTime(due, ZONE).day,
        status: "skipped",
        reason: "changed",
        attempts: 1,
      });
    }
  });

  it("cannot send two texts in one day when the time is moved after a text whose answer was lost", async () => {
    const alex = await byText();
    h.telnyx.reset();
    const due = await dueAt();
    // 07:30: the text goes, and its answer is lost on the way back.
    h.telnyx.state.trouble.push("lost_500");
    await runAt(after(due, 1));
    expect(h.telnyx.sent).toHaveLength(1);

    // 07:32: having just had the text, the person moves the reminder an hour later.
    await save(alex, { ...MORNING_BY_TEXT, morning: { on: true, at: "08:30" }, sms: { on: true } });
    // As if that save had been made at 07:32 on the day the text went.
    const later = after(due, 60);
    await h.db.update(reminders).set({ nextAt: later }).where(eq(reminders.kind, "morning"));
    expect(wallTime(later, ZONE)).toEqual({ day: wallTime(due, ZONE).day, time: "08:30" });

    // 08:30 the same day: nothing more goes, then or later.
    await runAt(after(later, 1));
    await runAt(after(later, 6));
    expect(h.telnyx.sent).toHaveLength(1);
    expect(h.telnyx.state.calls).toBe(1);
    expect(await deliveries()).toMatchObject([{ status: "skipped", reason: "changed" }]);
    // The next day's goes as usual.
    await runAt(after(await dueAt(), 1));
    expect(h.telnyx.sent).toHaveLength(2);
  });

  it.each<[string, (alex: Browser) => Promise<Response>, string]>([
    ["the number is removed", (alex) => alex.send("DELETE", "/api/reminders/phone"), PHONE],
    ["the number is given again", (alex) => givePhone(alex), PHONE],
    ["another number is given", (alex) => givePhone(alex, OTHER_PHONE), OTHER_PHONE],
    ["the phone replies STOP", () => signedHook(h.telnyx.received(PHONE, "STOP", "STOP")), PHONE],
  ])(
    "cannot send two texts in one day when %s after a text whose answer was lost",
    async (_, act, number) => {
      const alex = await byText();
      h.telnyx.reset();
      const due = await dueAt();
      h.telnyx.state.trouble.push("lost_500");
      await runAt(after(due, 1));
      expect(h.telnyx.sent).toHaveLength(1);

      expect((await act(alex)).status).toBe(200);
      // The row is kept, marked as not to be sent: the day stays taken.
      expect(await deliveries()).toMatchObject([
        { channel: "sms", status: "skipped", reason: "changed", attempts: 1 },
      ]);

      // The person confirms a number again where they need to, switches texts back on,
      // and the reminder comes due once more that same day.
      if (!(await read(alex)).sms.confirmed) {
        if ((await read(alex)).sms.number === null) await givePhone(alex, number);
        expect((await enterCode(alex, codeTextedTo(number))).status).toBe(200);
      }
      await save(alex, namingNumber(MORNING_BY_TEXT, number));
      const later = after(due, 60);
      await h.db.update(reminders).set({ nextAt: later }).where(eq(reminders.kind, "morning"));
      const codes = h.telnyx.sent.filter((text) => text.text.includes("your code is")).length;
      await runAt(after(later, 1));
      expect(h.telnyx.sent.filter((text) => !text.text.includes("your code is"))).toHaveLength(1);
      expect(h.telnyx.sent).toHaveLength(1 + codes);
    },
  );
});

describe("what the job makes of each answer from Telnyx", () => {
  type Expected = {
    /** What becomes of the delivery. */
    delivery: "failed" | "queued";
    reason: string;
    /** Text messages after it: left on, or switched off and why. */
    stopped?: "reply" | "undeliverable";
    /** The rest of the run's texts are not tried. */
    halts?: boolean;
    /** Logged as an error for someone to act on. */
    loud?: boolean;
  };
  const gone = (stopped: "reply" | "undeliverable", reason: string): Expected => ({
    delivery: "failed",
    reason,
    stopped,
  });
  const setUp: Expected = { delivery: "failed", reason: "sender_set_up", halts: true, loud: true };
  const funds: Expected = { delivery: "queued", reason: "sender_funds", halts: true, loud: true };
  const busy: Expected = { delivery: "queued", reason: "rate_limited" };
  const unclear: Expected = { delivery: "queued", reason: "sender_error" };
  const refused: Expected = { delivery: "failed", reason: "refused", loud: true };

  const answers: [string, Refusal, Expected][] = [
    ["the phone replied STOP", refusal("40300"), gone("reply", "stopped_by_reply")],
    ["not a valid number", refusal("40310"), gone("undeliverable", "undeliverable")],
    ["not in the right form", refusal("10016"), gone("undeliverable", "undeliverable")],
    ["not a valid number (10002)", refusal("10002"), gone("undeliverable", "undeliverable")],
    ["cannot be reached", refusal("40001"), gone("undeliverable", "undeliverable")],
    ["a landline", refusal("40012"), gone("undeliverable", "undeliverable")],
    ["our number is not verified", refusal("40329"), setUp],
    ["our number is not provisioned", refusal("40330"), setUp],
    ["our key is wrong", refusal("10009"), setUp],
    // Telnyx does not say which status comes with most codes, so the code is what counts.
    ["our key is wrong, under another status", refusal("10009", 400), setUp],
    ["our key may not do this", refusal("10010"), setUp],
    ["our key is wrong, with no code", { status: 401 }, setUp],
    ["no money in the account", refusal("20100"), funds],
    ["the account is paused", refusal("20012"), funds],
    ["the spending limit is reached", refusal("40333"), funds],
    ["too many requests", refusal("10011"), busy],
    ["too many requests, under another status", refusal("10011", 400), busy],
    ["the queue is full", refusal("40318"), busy],
    ["too many requests, with no code", { status: 429 }, busy],
    [
      "the first try is still under way",
      refusal("10036"),
      { delivery: "queued", reason: "still_sending" },
    ],
    // The same code as "not in the right form", but with this status it is Telnyx
    // saying it could not check the key just now: the number is fine.
    ["the key could not be checked", refusal("10016", 503), unclear],
    ["a fault at Telnyx", { status: 500 }, unclear],
    ["a fault at Telnyx, with a code", refusal("10007", 502), unclear],
    ["a code the app does not know", refusal("99999"), refused],
    ["a refusal with no code", { status: 400 }, refused],
    ["a key used for another message", refusal("10015", 422), refused],
  ];

  it.each(answers)("%s", async (_, answer, expected) => {
    await byText();
    await byText(SAM, OTHER_PHONE);
    h.telnyx.reset();
    logged.length = 0;
    const due = await dueAt();
    const samDue = await dueAt("morning", SAM);
    expect(samDue).toEqual(due);

    h.telnyx.state.refusals.push(answer);
    await runAt(after(due, 1));

    const rows = await deliveries();
    const hit = rows.find((d) => d.reason !== null);
    expect(hit).toMatchObject({
      channel: "sms",
      status: expected.delivery,
      reason: expected.reason,
      // A refusal of everything that leaves the text waiting was not a try of its own.
      attempts: expected.halts && expected.delivery === "queued" ? 0 : 1,
    });
    // After a refusal of everything the other person's text is not even tried.
    // After any other, it goes as usual.
    expect(h.telnyx.state.calls).toBe(expected.halts ? 1 : 2);
    expect(h.telnyx.sent).toHaveLength(expected.halts ? 0 : 1);

    const mine = hit?.userId === (await userId());
    expect(await settingsRow(mine ? ALEX : SAM)).toMatchObject({
      smsOn: expected.stopped === undefined,
      smsStopped: expected.stopped ?? null,
    });
    // The other person's settings are never touched by it.
    expect(await settingsRow(mine ? SAM : ALEX)).toMatchObject({ smsOn: true, smsStopped: null });

    const loud = logged.some((l) => l.includes('"level":"error"') && l.includes("sms_refused"));
    expect(loud).toBe(expected.loud ?? false);
    // Telnyx's own words about it name the phone number. None of them is logged.
    for (const secret of [PHONE, OTHER_PHONE, "7805550123", "4165550188", "was not sent"]) {
      expect(logMentions(secret), secret).toBe(false);
    }
  });

  it("tries again a few minutes later when Telnyx says not now, with the same key", async () => {
    await byText();
    h.telnyx.reset();
    const due = await dueAt();

    h.telnyx.state.refusals.push(refusal("10011"));
    await runAt(after(due, 1));
    expect(await deliveries()).toMatchObject([
      { status: "queued", reason: "rate_limited", attempts: 1 },
    ]);
    await runAt(after(due, 6));
    const [delivery] = await deliveries();
    expect(delivery).toMatchObject({ status: "sent", reason: null, attempts: 2 });
    expect(h.telnyx.sent).toHaveLength(1);
    expect(h.telnyx.state.keys).toEqual([delivery?.id, delivery?.id]);
  });

  it("stops trying after a few goes", async () => {
    await byText();
    h.telnyx.reset();
    const due = await dueAt();
    const runs = MAX_REMINDER_ATTEMPTS + 2;
    h.telnyx.state.refusals.push(...Array.from({ length: runs }, () => ({ status: 500 })));
    for (let run = 0; run < runs; run++) await runAt(after(due, 1 + run));
    expect(h.telnyx.state.calls).toBe(MAX_REMINDER_ATTEMPTS);
    expect(await deliveries()).toMatchObject([
      { status: "failed", reason: "sender_error", attempts: MAX_REMINDER_ATTEMPTS },
    ]);
  });

  it("keeps a text waiting through a long refusal of everything, then gives up when it is too late", async () => {
    await byText();
    h.telnyx.reset();
    const due = await dueAt();
    const runs = MAX_REMINDER_ATTEMPTS + 3;
    h.telnyx.state.refusals.push(...Array.from({ length: runs }, () => refusal("20100")));
    for (let run = 0; run < runs; run++) await runAt(after(due, 1 + run * 5));
    expect(h.telnyx.state.calls).toBe(runs);
    expect(await deliveries()).toMatchObject([{ status: "queued", reason: "sender_funds" }]);

    await runAt(after(due, REMINDER_GRACE_MINUTES + 1));
    expect(h.telnyx.sent).toHaveLength(0);
    expect(await deliveries()).toMatchObject([{ status: "missed", reason: "late" }]);
  });

  it("has all its tries left after a refusal of everything: those were not tries of its own", async () => {
    await byText();
    h.telnyx.reset();
    const due = await dueAt();
    // Three runs with no money in the account, as many as a text has tries.
    h.telnyx.state.refusals.push(...Array.from({ length: 3 }, () => refusal("20100")));
    for (let run = 0; run < 3; run++) {
      await runAt(after(due, 1 + run * 5));
      expect(await deliveries()).toMatchObject([
        { status: "queued", reason: "sender_funds", attempts: 0 },
      ]);
    }
    // The account is topped up. An ordinary "not now" then gets the usual tries: the
    // second still leaves it waiting, and the third try sends it.
    h.telnyx.state.refusals.push({ status: 500 }, refusal("10011"));
    await runAt(after(due, 16));
    expect(await deliveries()).toMatchObject([
      { status: "queued", reason: "sender_error", attempts: 1 },
    ]);
    await runAt(after(due, 21));
    expect(await deliveries()).toMatchObject([
      { status: "queued", reason: "rate_limited", attempts: 2 },
    ]);
    await runAt(after(due, 26));
    const [delivery] = await deliveries();
    expect(delivery).toMatchObject({ status: "sent", attempts: MAX_REMINDER_ATTEMPTS });
    expect(h.telnyx.sent).toHaveLength(1);
    // Every request was for the same message.
    expect(new Set(h.telnyx.state.keys)).toEqual(new Set([delivery?.id]));
  });

  it("neither loses nor wins back a try of its own when a refusal of everything comes between them", async () => {
    await byText();
    h.telnyx.reset();
    const due = await dueAt();
    h.telnyx.state.refusals.push(
      { status: 500 },
      refusal("20100"),
      refusal("10011"),
      refusal("10011"),
    );
    const seen: string[] = [];
    for (let run = 0; run < 5; run++) {
      await runAt(after(due, 1 + run * 5));
      const [delivery] = await deliveries();
      seen.push(`${delivery?.status} ${delivery?.reason} ${delivery?.attempts}`);
    }
    expect(seen).toEqual([
      "queued sender_error 1",
      "queued sender_funds 1",
      "queued rate_limited 2",
      `failed rate_limited ${MAX_REMINDER_ATTEMPTS}`,
      `failed rate_limited ${MAX_REMINDER_ATTEMPTS}`,
    ]);
    expect(h.telnyx.state.calls).toBe(4);
  });

  it.each<[Trouble]>([["lost_500"], ["lost_dropped"]])(
    "does not send a second text when only the answer to the first was lost (%s)",
    async (trouble) => {
      await byText();
      h.telnyx.reset();
      const due = await dueAt();

      // Telnyx took the text and sent it. The app never heard so.
      h.telnyx.state.trouble.push(trouble);
      await runAt(after(due, 1));
      expect(h.telnyx.sent).toHaveLength(1);
      expect(await deliveries()).toMatchObject([
        { status: "queued", reason: "sender_error", attempts: 1 },
      ]);

      // The next run asks again with the same key, and Telnyx answers as it did the
      // first time, sending nothing more.
      await runAt(after(due, 6));
      const [delivery] = await deliveries();
      expect(delivery).toMatchObject({ status: "sent", attempts: 2 });
      expect(h.telnyx.sent).toHaveLength(1);
      expect(h.telnyx.state.keys).toEqual([delivery?.id, delivery?.id]);
    },
  );

  it("tries again after a connection that failed before Telnyx saw anything", async () => {
    await byText();
    h.telnyx.reset();
    const due = await dueAt();
    h.telnyx.state.trouble.push("down");
    await runAt(after(due, 1));
    expect(await deliveries()).toMatchObject([{ status: "queued", reason: "sender_error" }]);
    await runAt(after(due, 6));
    expect(h.telnyx.sent).toHaveLength(1);
    expect(await deliveries()).toMatchObject([{ status: "sent", attempts: 2 }]);
  });

  it("gives every delivery a key of its own", async () => {
    await byText(ALEX, PHONE, {
      ...MORNING_BY_TEXT,
      evening: { on: true, at: "07:30" },
    });
    await byText(SAM, OTHER_PHONE);
    h.telnyx.reset();
    await runAt(after(await dueAt(), 1));
    const ids = (await deliveries()).map((d) => d.id).sort();
    expect(ids).toHaveLength(3);
    expect(h.telnyx.sent.map((text) => text.key).sort()).toEqual(ids);
  });

  it("gives up waiting on a sender that never answers, or breaks, and tries that one again", async () => {
    const senders: [string, SmsSender][] = [
      ["never answers", { send: () => new Promise(() => undefined) }],
      ["breaks", { send: () => Promise.reject(new Error(`could not reach ${PHONE}`)) }],
    ];
    for (const [what, sms] of senders) {
      await h.reset();
      await byText();
      h.telnyx.reset();
      const due = await dueAt();
      const counts = await sendDueReminders(h.db, h.env, {
        now: after(due, 1),
        email: cloudflareEmail(h.env.EMAIL),
        sms,
        sendTimeout: 30,
      });
      expect(counts, what).toMatchObject({ put_back: 1, failed: 0, sent: 0 });
      expect(await deliveries(), what).toMatchObject([
        { status: "queued", reason: "sender_error", attempts: 1 },
      ]);
      // The real sender is back for the next run, and is asked, with the same key.
      await runAt(after(due, 6));
      const [delivery] = await deliveries();
      expect(delivery, what).toMatchObject({ status: "sent", attempts: 2 });
      expect(h.telnyx.state.keys).toEqual([delivery?.id]);
    }
  });

  it("does not wait for ever on Telnyx itself", async () => {
    const sender = telnyxSms(h.telnyx.fetch, TELNYX_API_KEY, 30);
    const message = { from: SMS_FROM, to: PHONE, text: "Hello.", key: "key-1" };
    for (const trouble of ["silent", "lost_silent"] as const) {
      h.telnyx.state.trouble.push(trouble);
      expect(await sender.send(message), trouble).toEqual({
        ok: false,
        code: "sender_error",
        again: true,
        gone: false,
        halt: false,
      });
    }
    // The one that was lost had gone all the same, and asking again does not repeat it.
    expect(await sender.send(message)).toEqual({ ok: true });
    expect(h.telnyx.sent).toHaveLength(1);
  });

  it("asks Telnyx in the way Telnyx documents", async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const spy: typeof fetch = (input, init) => {
      calls.push({ url: String(input), init });
      return h.telnyx.fetch(input, init);
    };
    const result = await telnyxSms(spy, TELNYX_API_KEY).send({
      from: SMS_FROM,
      to: PHONE,
      text: "Hello.",
      key: "0193-abc_DEF",
    });
    expect(result).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.telnyx.com/v2/messages");
    expect(calls[0]?.init?.method).toBe("POST");
    const headers = new Headers(calls[0]?.init?.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${TELNYX_API_KEY}`);
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("idempotency-key")).toBe("0193-abc_DEF");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      from: SMS_FROM,
      to: PHONE,
      text: "Hello.",
      type: "SMS",
      encoding: "gsm7",
    });

    // A wrong key is Telnyx's to refuse, and stops everything.
    expect(
      await telnyxSms(h.telnyx.fetch, "wrong-key").send({
        from: SMS_FROM,
        to: PHONE,
        text: "Hello.",
        key: "key-2",
      }),
    ).toMatchObject({ ok: false, code: "sender_set_up", again: false, halt: true });
    // A text with a character outside the small set is refused, not sent as several.
    expect(
      await telnyxSms(h.telnyx.fetch, TELNYX_API_KEY).send({
        from: SMS_FROM,
        to: PHONE,
        text: "It’s ready — look",
        key: "key-3",
      }),
    ).toMatchObject({ ok: false, code: "refused", again: false });
    expect(h.telnyx.sent).toHaveLength(1);
  });

  it("switches texts off for a phone that replied STOP, and sends it nothing more", async () => {
    const alex = await byText();
    h.telnyx.reset();
    h.telnyx.state.optedOut.add(PHONE);
    await runAt(after(await dueAt(), 1));
    expect(await deliveries()).toMatchObject([{ status: "failed", reason: "stopped_by_reply" }]);
    expect((await read(alex)).settings.sms).toEqual({ on: false, stopped: "reply" });

    // No more attempts on later days.
    await runAt(after(await dueAt(), 1));
    expect(h.telnyx.state.calls).toBe(1);
  });

  it("leaves a number given while a text was being sent alone, whatever that text's answer", async () => {
    const alex = await byText();
    h.telnyx.reset();
    const due = await dueAt();
    // While the text to the old number waits for Telnyx's answer, the person gives a new
    // number, confirms it and switches texts on for it. Then the old number's answer
    // comes: it replied STOP.
    const slowAnswer: SmsSender = {
      async send() {
        await confirmPhone(alex, OTHER_PHONE);
        await save(alex, namingNumber(MORNING_BY_TEXT, OTHER_PHONE));
        return { ok: false, code: "stopped_by_reply", again: false, gone: true };
      },
    };
    await sendDueReminders(h.db, h.env, { now: after(due, 1), email: null, sms: slowAnswer });

    expect(await deliveries()).toMatchObject([
      { channel: "sms", status: "failed", reason: "stopped_by_reply" },
    ]);
    // What the old number said is not held against the new one.
    expect(await settingsRow()).toMatchObject({ smsOn: true, smsStopped: null });
    expect((await phoneRow())?.number).toBe(OTHER_PHONE);
  });
});

describe("one route's trouble and the other route", () => {
  it("a refusal of all email does not stop the texts", async () => {
    await byText(ALEX, PHONE, BY_BOTH);
    await byText(SAM, OTHER_PHONE, BY_BOTH);
    h.telnyx.reset();
    const due = await dueAt();

    h.email.state.failures.push("E_DAILY_LIMIT_EXCEEDED");
    await runAt(after(due, 1));
    // One refusal was enough for email: the second person's was not even tried.
    expect(h.email.state.calls).toBe(1);
    expect(h.telnyx.sent.map((text) => text.to).sort()).toEqual([OTHER_PHONE, PHONE].sort());
    expect((await deliveries()).map((d) => `${d.channel} ${d.status}`)).toEqual([
      "email queued",
      "email queued",
      "sms sent",
      "sms sent",
    ]);

    // Both emails go once the limit has lifted, and no text goes twice.
    await runAt(after(due, 6));
    expect(h.email.sent).toHaveLength(2);
    expect(h.telnyx.sent).toHaveLength(2);
  });

  it("a refusal of all texts does not stop the email", async () => {
    await byText(ALEX, PHONE, BY_BOTH);
    await byText(SAM, OTHER_PHONE, BY_BOTH);
    h.telnyx.reset();
    const due = await dueAt();

    h.telnyx.state.refusals.push(refusal("20100"));
    await runAt(after(due, 1));
    expect(h.telnyx.state.calls).toBe(1);
    expect(h.email.sent).toHaveLength(2);
    expect((await deliveries()).map((d) => `${d.channel} ${d.status}`)).toEqual([
      "email sent",
      "email sent",
      "sms queued",
      "sms queued",
    ]);

    await runAt(after(due, 6));
    expect(h.telnyx.sent).toHaveLength(2);
    expect(h.email.sent).toHaveLength(2);
  });

  it("a long queue of refused email does not crowd the texts out of the run", async () => {
    const sam = await signedIn(SAM);
    await save(sam, { ...BY_BOTH, sms: { on: false } });
    await byText();
    h.telnyx.reset();
    const due = await dueAt();
    // More emails waiting than one run takes, every one of them due before the text.
    const samId = await userId(SAM);
    await h.db.insert(reminderDeliveries).values(
      Array.from({ length: 501 }, (_, n) => ({
        userId: samId,
        kind: "morning",
        day: new Date(Date.UTC(2020, 0, 1 + n)).toISOString().slice(0, 10),
        channel: "email",
        dueAt: after(due, -10),
      })),
    );

    h.email.state.failures.push("E_DAILY_LIMIT_EXCEEDED");
    await runAt(after(due, 1));
    expect(h.email.state.calls).toBe(1);
    expect(h.email.sent).toHaveLength(0);
    expect(h.telnyx.sent.map((text) => text.to)).toEqual([PHONE]);
  });

  /** Many reminders of one person's, each for a different day, all waiting since `due`. */
  async function manyWaiting(identity: typeof ALEX, channel: string, due: Date, count: number) {
    const id = await userId(identity);
    await h.db.insert(reminderDeliveries).values(
      Array.from({ length: count }, (_, n) => ({
        userId: id,
        kind: "morning",
        day: new Date(Date.UTC(2020, 0, 1 + n)).toISOString().slice(0, 10),
        channel,
        dueAt: due,
      })),
    );
  }
  /** A sender that never answers. */
  const silent = { send: () => new Promise<never>(() => undefined) };

  it("texts that get no answer do not use up the run: a later email still goes in it", async () => {
    await byText(ALEX, PHONE, BY_BOTH);
    h.telnyx.reset();
    const due = await dueAt();
    // More texts waiting, all older than the email, than the whole run has time for:
    // each takes its full 50 milliseconds, and the run has 3000. The numbers leave a
    // slow machine a second and a half to do everything else.
    await manyWaiting(ALEX, "sms", after(due, -10), 60);

    const counts = await sendDueReminders(h.db, h.env, {
      now: after(due, 1),
      email: cloudflareEmail(h.env.EMAIL),
      sms: silent,
      sendTimeout: 50,
      budget: 3000,
    });
    // Texts had their half of the run and no more. The email went in the other half.
    expect(h.email.sent.map((message) => message.to)).toEqual([ALEX.email]);
    expect(counts.sent).toBe(1);
    expect(counts.put_back).toBeGreaterThan(0);
    expect(counts.put_back).toBeLessThan(45);
    // No "not now" is turned into a refusal of everything by this: each text that was
    // tried is waiting, to be asked again with the same key.
    const texts = (await deliveries()).filter((d) => d.channel === "sms");
    expect(new Set(texts.map((d) => `${d.status} ${d.reason}`))).toEqual(
      new Set(["queued sender_error", "queued null"]),
    );
  });

  it("emails that get no answer do not use up the run: a later text still goes in it", async () => {
    await byText(ALEX, PHONE, BY_BOTH);
    h.telnyx.reset();
    const due = await dueAt();
    await manyWaiting(ALEX, "email", after(due, -10), 60);

    const counts = await sendDueReminders(h.db, h.env, {
      now: after(due, 1),
      email: silent,
      sms: telnyxSms(h.network, TELNYX_API_KEY),
      sendTimeout: 50,
      budget: 3000,
    });
    expect(h.telnyx.sent.map((text) => text.to)).toEqual([PHONE]);
    expect(counts.sent).toBe(1);
    expect(counts.failed).toBeGreaterThan(0);
    expect(counts.failed).toBeLessThan(45);
  });

  it("a route with nothing waiting takes no share: the other has the whole run", async () => {
    // Texts only, so nothing is waiting to go by email. Fifty at 50 milliseconds each
    // is more than half of the run's 4000, and less than all of it.
    await byText();
    h.telnyx.reset();
    const due = await dueAt();
    await manyWaiting(ALEX, "sms", after(due, -10), 50);

    const counts = await sendDueReminders(h.db, h.env, {
      now: after(due, 1),
      email: cloudflareEmail(h.env.EMAIL),
      sms: silent,
      sendTimeout: 50,
      budget: 4000,
    });
    expect(h.email.sent).toHaveLength(0);
    expect(counts.put_back).toBeGreaterThan(45);
  });

  it("a long queue of texts does not use up the run's count of sends: a later email still goes", async () => {
    // Sam switched texts off after these were planned, so each is passed over quickly.
    const sam = await signedIn(SAM);
    await save(sam, TEXTS_OFF);
    await byText(ALEX, PHONE, BY_BOTH);
    h.telnyx.reset();
    const due = await dueAt();
    // As many texts as one run takes by one route when both routes have something
    // waiting, every one of them due before the email.
    await manyWaiting(SAM, "sms", after(due, -10), 250);

    await runAt(after(due, 1));
    expect(h.email.sent.map((message) => message.to)).toEqual([ALEX.email]);
    // Alex's own text waits for the next run, which is minutes away.
    expect(h.telnyx.sent).toHaveLength(0);
    await runAt(after(due, 6));
    expect(h.telnyx.sent.map((text) => text.to)).toEqual([PHONE]);
    expect(h.email.sent).toHaveLength(1);
  });

  it("a number that cannot be texted leaves that person's email alone", async () => {
    const alex = await byText(ALEX, PHONE, BY_BOTH);
    h.telnyx.reset();
    h.telnyx.state.refusals.push(refusal("40012"));
    await runAt(after(await dueAt(), 1));
    const { settings } = await read(alex);
    expect(settings.sms).toEqual({ on: false, stopped: "undeliverable" });
    expect(settings.email).toEqual({ on: true, stopped: null });
    expect(h.email.sent).toHaveLength(1);
  });

  it("an email refused as suppressed leaves that person's texts alone", async () => {
    const alex = await byText(ALEX, PHONE, BY_BOTH);
    h.telnyx.reset();
    h.email.state.suppressed.add(ALEX.email);
    await runAt(after(await dueAt(), 1));
    const { settings } = await read(alex);
    // It may be the sender's address, so email is not switched off either.
    expect(settings.email).toEqual({ on: true, stopped: null });
    expect(settings.sms).toEqual({ on: true, stopped: null });
    expect(h.telnyx.sent).toHaveLength(1);
  });
});

describe("the webhook Telnyx calls", () => {
  /** Alex and Sam share a phone; Kim has another. All three have texts on, and one waiting. */
  async function threePeople() {
    const alex = await byText(ALEX, PHONE, BY_BOTH);
    const sam = await byText(SAM, PHONE);
    const kim = await byText(KIM, OTHER_PHONE);
    for (const who of [ALEX, SAM, KIM]) await waitingText(who);
    h.telnyx.reset();
    logged.length = 0;
    return { alex, sam, kim };
  }

  const textsOn = async () =>
    Promise.all([ALEX, SAM, KIM].map(async (who) => (await settingsRow(who))?.smsOn));

  it("switches texts off for every account with the number that replied STOP, and nobody else", async () => {
    const { alex, sam, kim } = await threePeople();

    const res = await signedHook(h.telnyx.received(PHONE, "STOP", "STOP"));
    expect(res.status).toBe(200);

    for (const person of [alex, sam]) {
      const answer = await read(person);
      expect(answer.settings.sms).toEqual({ on: false, stopped: "reply" });
      // What the page needs to say "text START to this number first".
      expect(answer.sms).toMatchObject({ number: PHONE, confirmed: true, from: SMS_FROM });
    }
    expect((await read(kim)).settings.sms).toEqual({ on: true, stopped: null });
    // Email is another matter, and the times are untouched.
    expect((await read(alex)).settings.email).toEqual({ on: true, stopped: null });
    expect((await read(alex)).settings.morning).toEqual({ on: true, at: "07:30" });
    // Their waiting texts are gone; Kim's is not.
    expect((await deliveries()).map((d) => d.userId)).toEqual([await userId(KIM)]);

    // Nothing more goes to that phone.
    await runAt(new Date(Date.now() + MINUTE));
    expect(h.telnyx.sent.map((text) => text.to)).toEqual([OTHER_PHONE]);
  });

  it("goes on saying why until texts are switched back on", async () => {
    const { alex } = await threePeople();
    await signedHook(h.telnyx.received(PHONE, "STOP", "STOP"));

    // Saving the times meanwhile does not clear the notice.
    const saved = await save(alex, { ...BY_BOTH, sms: { on: false }, email: { on: true } });
    expect(saved.settings.sms).toEqual({ on: false, stopped: "reply" });
    // Switching back on is the person's call, takes agreeing again, and clears it.
    expect(
      await errorCode(await alex.send("PUT", "/api/reminders", { ...BY_BOTH, sms: { on: true } })),
    ).toBe("sms_agreement_needed");
    expect((await save(alex, BY_BOTH)).settings.sms).toEqual({ on: true, stopped: null });
  });

  it("goes by Telnyx's mark, whatever the word was", async () => {
    // Telnyx can be set to take other words as STOP, in French for one.
    await threePeople();
    expect((await signedHook(h.telnyx.received(PHONE, "ARRET", "STOP"))).status).toBe(200);
    expect(await textsOn()).toEqual([false, false, true]);
  });

  it("takes any of Telnyx's stop words, when Telnyx has not marked the text itself", async () => {
    for (const word of ["STOP", " stop ", "Unsubscribe", "STOP ALL", "opt-out", "quit\n"]) {
      await h.reset();
      await threePeople();
      expect((await signedHook(h.telnyx.received(PHONE, word))).status, word).toBe(200);
      expect(await textsOn(), word).toEqual([false, false, true]);
    }
  });

  it("changes nothing for START, HELP, an ordinary text or any other event", async () => {
    await threePeople();
    const bodies = [
      h.telnyx.received(PHONE, "START", "START"),
      h.telnyx.received(PHONE, "HELP", "HELP"),
      h.telnyx.received(PHONE, "UNSTOP", "START"),
      h.telnyx.received(PHONE, "please stop by later"),
      h.telnyx.received(PHONE, "Thanks!"),
      h.telnyx.event("message.sent", { to: [{ phone_number: PHONE, status: "sent" }] }),
      h.telnyx.event("message.finalized", {
        text: "STOP",
        from: { phone_number: PHONE },
        to: [{ phone_number: PHONE, status: "delivery_failed" }],
        errors: [{ code: "40012", title: "Invalid messaging destination number" }],
      }),
      // Signed, but not something the app can read.
      "not json at all",
      "null",
      "[]",
      JSON.stringify({ data: null }),
      JSON.stringify({ data: { event_type: "message.received" } }),
      JSON.stringify({ data: { event_type: "message.received", payload: { text: "STOP" } } }),
      // A number in a form no account could hold.
      h.telnyx.received("7805550123", "STOP", "STOP"),
    ];
    for (const body of bodies) {
      const res = await signedHook(body);
      expect(res.status, body).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
    }
    expect(await textsOn()).toEqual([true, true, true]);
    expect(await deliveries()).toHaveLength(3);
  });

  it("answers 200 to a STOP from a number nobody here has", async () => {
    await threePeople();
    const res = await signedHook(h.telnyx.received("+16045550199", "STOP", "STOP"));
    expect(res.status).toBe(200);
    expect(await textsOn()).toEqual([true, true, true]);
  });

  it("takes a STOP from someone who has a number and has never saved any reminders", async () => {
    // A number confirmed, and nothing else: there is no row of settings to change.
    const alex = await signedIn();
    await confirmPhone(alex);
    expect(await settingsRow()).toBeUndefined();
    h.telnyx.reset();
    logged.length = 0;

    const res = await signedHook(h.telnyx.received(PHONE, "STOP", "STOP"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    // Nothing was on, so nothing was switched off, and the log does not say otherwise.
    const [line] = logged.filter((entry) => entry.includes('"telnyx.webhook"'));
    expect(JSON.parse(line ?? "{}")).toMatchObject({ eventType: "message.received", stopped: 0 });
    expect(await settingsRow()).toBeUndefined();
    expect((await read(alex)).settings.sms).toEqual({ on: false, stopped: null });
    expect((await read(alex)).sms).toMatchObject({ number: PHONE, state: "ready" });

    // Telnyx blocks the phone all the same. Switching texts on works, and the first
    // text is then refused, which is when the page learns to say why.
    h.telnyx.state.optedOut.add(PHONE);
    expect((await save(alex)).settings.sms).toEqual({ on: true, stopped: null });
    await runAt(after(await dueAt(), 1));
    expect(h.telnyx.sent).toHaveLength(0);
    expect(await deliveries()).toMatchObject([{ status: "failed", reason: "stopped_by_reply" }]);
    expect((await read(alex)).settings.sms).toEqual({ on: false, stopped: "reply" });
  });

  it("counts, in its log line, only the accounts whose settings it changed", async () => {
    await threePeople();
    const body = h.telnyx.received(PHONE, "STOP", "STOP");
    await signedHook(body);
    // Telnyx sends the same event again, as it does when it is not sure we heard.
    await signedHook(body);
    const counts = logged
      .filter((line) => line.includes('"telnyx.webhook"'))
      .map((line) => (JSON.parse(line) as { stopped: number }).stopped);
    expect(counts).toEqual([2, 0]);
    expect(await textsOn()).toEqual([false, false, true]);
  });

  it("tells nothing to an account that gave the number and never confirmed it", async () => {
    // Whoever typed a number has not shown the phone is theirs. If the page told them
    // when it replied STOP, they could watch somebody else's phone from their account.
    const alex = await signedIn();
    await save(alex, TEXTS_OFF);
    await givePhone(alex);
    const res = await signedHook(h.telnyx.received(PHONE, "STOP", "STOP"));
    expect(res.status).toBe(200);
    expect((await read(alex)).settings.sms).toEqual({ on: false, stopped: null });
  });

  it("refuses anything not signed by Telnyx, just now, exactly as it arrived", async () => {
    await threePeople();
    const body = h.telnyx.received(PHONE, "STOP", "STOP");
    const good = await h.telnyx.sign(body);
    const now = Math.floor(Date.now() / 1000);
    const stranger = await createFakeTelnyx();
    const signature = good["telnyx-signature-ed25519"] ?? "";
    const timestamp = good["telnyx-timestamp"] ?? "";

    const attempts: [string, string, Record<string, string>][] = [
      ["no headers", body, {}],
      ["no signature", body, { "telnyx-timestamp": timestamp }],
      ["no time", body, { "telnyx-signature-ed25519": signature }],
      ["someone else's key", body, await stranger.sign(body)],
      ["a changed body", body.replace(PHONE, OTHER_PHONE), good],
      ["a body tidied up after signing", JSON.stringify(JSON.parse(body), null, 1), good],
      ["a changed time", body, { ...good, "telnyx-timestamp": String(now - 1) }],
      ["a call recorded six minutes ago", body, await h.telnyx.sign(body, now - 360)],
      ["a time just outside what is allowed", body, await h.telnyx.sign(body, now - 310)],
      ["a time from the future", body, await h.telnyx.sign(body, now + 310)],
      ["a time that is not a number", body, { ...good, "telnyx-timestamp": "now" }],
      ["a time in milliseconds", body, await h.telnyx.sign(body, now * 1000)],
      ["an empty signature", body, { ...good, "telnyx-signature-ed25519": "" }],
      ["a signature that is not base64", body, { ...good, "telnyx-signature-ed25519": "!!!" }],
      ["a signature cut short", body, { ...good, "telnyx-signature-ed25519": signature.slice(4) }],
      [
        "a signature of all zeros",
        body,
        { ...good, "telnyx-signature-ed25519": btoa("\0".repeat(64)) },
      ],
    ];
    for (const [what, sent, headers] of attempts) {
      const res = await hook(sent, headers);
      expect(res.status, what).toBe(401);
      expect(await errorCode(res), what).toBe("bad_signature");
    }
    expect(await textsOn()).toEqual([true, true, true]);
    expect(await deliveries()).toHaveLength(3);

    // A little late, or a little early, is still good: clocks differ.
    for (const drift of [-280, 280]) {
      await h.db.update(reminderSettings).set({ smsOn: true, smsStopped: null });
      expect((await hook(body, await h.telnyx.sign(body, now + drift))).status).toBe(200);
      expect(await textsOn()).toEqual([false, false, true]);
    }
  });

  it("is not there at all until text messages are set up", async () => {
    await threePeople();
    const body = h.telnyx.received(PHONE, "STOP", "STOP");
    const { TELNYX_API_KEY: _, ...noKey } = h.env;
    for (const env of [noKey, { ...h.env, TELNYX_PUBLIC_KEY: "replace-me" }]) {
      const res = await hook(body, await h.telnyx.sign(body), env);
      expect(res.status).toBe(404);
    }
    expect(await textsOn()).toEqual([true, true, true]);
  });

  it("takes a body of ordinary size and turns away an enormous one", async () => {
    const big = h.telnyx.event("message.finalized", { text: "x".repeat(40 * 1024) });
    expect((await signedHook(big)).status).toBe(200);
    const huge = h.telnyx.event("message.finalized", { text: "x".repeat(70 * 1024) });
    expect((await signedHook(huge)).status).toBe(413);
  });

  it("logs the kind of event and a count: never the number or the words", async () => {
    await threePeople();
    await signedHook(h.telnyx.received(PHONE, "STOP", "STOP"));
    await signedHook(h.telnyx.received(OTHER_PHONE, "A private thought", undefined));
    await signedHook(h.telnyx.event("A private thought", {}));
    await hook(h.telnyx.received(PHONE, "STOP", "STOP"), {});

    const lines = logged.filter((line) => line.includes('"telnyx.webhook"'));
    expect(lines.map((line) => JSON.parse(line))).toMatchObject([
      { eventType: "message.received", stopped: 2 },
      { eventType: "message.received", stopped: 0 },
      { eventType: "other", stopped: 0 },
    ]);
    for (const secret of [PHONE, OTHER_PHONE, "7805550123", "4165550188", "private thought"]) {
      expect(logMentions(secret), secret).toBe(false);
    }
  });

  it("does not open any other door: other changes still need the app's own pages", async () => {
    const alex = await byText();
    const body = JSON.stringify({ number: OTHER_PHONE });
    const signature = await h.telnyx.sign(body);
    const noOrigin = { "content-type": "application/json", ...signature };
    for (const [method, path] of [
      ["PUT", "/api/reminders/phone"],
      ["DELETE", "/api/reminders/phone"],
      ["POST", "/api/reminders/phone/confirm"],
      ["PUT", "/api/reminders"],
      ["POST", "/api/telnyx/webhook/"],
      ["POST", "/api/telnyx/webhook/extra"],
      ["POST", "/api/telnyx"],
      ["PUT", "/api/telnyx/webhook/../../reminders/phone"],
    ] as const) {
      const res = await alex.request(path, { method, headers: noOrigin, body });
      expect(await errorCode(res), `${method} ${path}`).toBe("cross_site_request");
    }
    expect((await read(alex)).sms).toMatchObject({ number: PHONE, state: "ready" });
    // And the webhook's own address takes nothing but a signed POST.
    const put = await alex.request("/api/telnyx/webhook", {
      method: "PUT",
      headers: noOrigin,
      body,
    });
    expect(put.status).toBe(404);
  });
});

describe("what is kept about a phone number", () => {
  it("is in the person's export: the number, when it was confirmed and where its code stands, never the code", async () => {
    const alex = await byText();
    const sam = await signedIn(SAM);
    await givePhone(sam, OTHER_PHONE);
    const samRow = await phoneRow(SAM);
    await givePhone(alex);
    const alexRow = await phoneRow();
    await enterCode(alex, codeTextedTo());
    await save(alex);
    await runAt(after(await dueAt(), 1));

    const text = await (await alex.request("/api/account/export")).text();
    const exported = JSON.parse(text) as Record<string, Record<string, unknown>[]>;
    // Confirmed, so no code is waiting.
    expect(exported.phones).toEqual([
      { number: PHONE, confirmedAt: expect.any(String), codeExpiresAt: null, codeTries: 0 },
    ]);
    expect(exported.reminder_settings).toMatchObject([
      { smsOn: true, smsAgreedTo: SMS_AGREEMENT_VERSION, smsStopped: null },
    ]);
    expect(exported.reminder_settings?.[0]?.smsAgreedAt).toEqual(expect.any(String));
    expect(exported.reminder_deliveries).toMatchObject([{ channel: "sms", status: "sent" }]);
    // Nobody else's number, and no stored code: not a spent one, not one still live.
    expect(text).not.toContain(OTHER_PHONE);
    expect(alexRow?.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(text).not.toContain(alexRow?.codeHash ?? "no hash");
    expect(text).not.toMatch(/codeHash|code_hash|numberKey|number_key/);
    // When each of their codes was sent, and nothing about where to.
    expect(exported.phone_codes_sent).toEqual([
      { sentAt: expect.any(String) },
      { sentAt: expect.any(String) },
    ]);
    for (const sent of await h.db.select().from(phoneCodesSent)) {
      expect(text).not.toContain(sent.numberKey);
    }

    // One still waiting to be entered is left out too. What the privacy page says is
    // kept with it is shown: when it stops working, and how many wrong tries it has had.
    expect(await errorCode(await enterCode(sam, wrong(codeTextedTo(OTHER_PHONE))))).toBe(
      "wrong_code",
    );
    const samText = await (await sam.request("/api/account/export")).text();
    expect(JSON.parse(samText).phones).toEqual([
      {
        number: OTHER_PHONE,
        confirmedAt: null,
        codeExpiresAt: samRow?.codeExpiresAt?.toISOString(),
        codeTries: 1,
      },
    ]);
    expect(samRow?.codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(samText).not.toContain(samRow?.codeHash ?? "no hash");
    expect(samText).not.toContain(codeTextedTo(OTHER_PHONE));
    expect(samText).not.toMatch(/codeHash|code_hash|numberKey|number_key/);
  });

  it("lists no phone once the number has been removed", async () => {
    const alex = await byText();
    await alex.send("DELETE", "/api/reminders/phone");
    const text = await (await alex.request("/api/account/export")).text();
    expect(JSON.parse(text).phones).toEqual([]);
    expect(text).not.toContain(PHONE);
    expect(text).not.toContain(PHONE.slice(2));
  });

  it("goes when the account is deleted, all but the count of codes sent, which names no account", async () => {
    const alex = await byText();
    const sam = await byText(SAM, OTHER_PHONE);
    await waitingText();
    const before = await h.db.select().from(phoneCodesSent).orderBy(phoneCodesSent.sentAt);
    expect(before.map((row) => row.userId)).toEqual([await userId(), await userId(SAM)]);

    expect((await alex.send("DELETE", "/api/account")).status).toBeLessThan(300);
    expect((await h.db.select().from(phones)).map((row) => row.number)).toEqual([OTHER_PHONE]);
    expect(await h.db.select().from(reminderDeliveries)).toHaveLength(0);
    // What is left of Alex's: a time and the keyed hash of a number, tied to nobody.
    const left = await h.db.select().from(phoneCodesSent).orderBy(phoneCodesSent.sentAt);
    expect(left).toEqual([{ ...before[0], userId: null }, before[1]]);
    expect(JSON.stringify(left)).not.toContain(PHONE);
    expect(JSON.stringify(left)).not.toContain(PHONE.slice(2));

    // It is in nobody's download: Sam's still shows Sam's own one code and no more.
    const exported = JSON.parse(await (await sam.request("/api/account/export")).text());
    expect(exported.phone_codes_sent).toEqual([{ sentAt: expect.any(String) }]);

    // And it goes like any other, a day after the code was sent.
    await minutesPass(24 * 60 + 1);
    await runScheduled(h.env, { cron: HOUSEKEEPING_CRON, fetch: h.auth0.fetch });
    expect(await h.db.select().from(phoneCodesSent)).toHaveLength(0);
  });

  it("cannot be used to pester a phone by deleting the account and starting another", async () => {
    // Three codes to somebody else's phone, which is all that phone may be sent in a day.
    const first = await signedIn();
    for (let n = 0; n < PHONE_CODES_PER_NUMBER_PER_DAY; n++) {
      expect((await givePhone(first)).status).toBe(200);
    }
    expect((await first.send("DELETE", "/api/account")).status).toBeLessThan(300);
    expect(await h.db.select().from(users)).toHaveLength(0);

    // The same person signs up again, with the same address, and asks for a fourth.
    const second = await signedIn();
    expect(await phoneRow()).toBeUndefined();
    const res = await givePhone(second);
    expect(res.status).toBe(429);
    expect(await errorCode(res)).toBe("too_many_codes");
    expect(h.telnyx.sent.filter((text) => text.to === PHONE)).toHaveLength(
      PHONE_CODES_PER_NUMBER_PER_DAY,
    );
    expect(await phoneRow()).toBeUndefined();
    // Anyone else is refused for that phone too. Another phone is another matter, and
    // the new account's own limits start where any new account's do.
    expect((await givePhone(await signedIn(SAM))).status).toBe(429);
    expect((await givePhone(second, OTHER_PHONE)).status).toBe(200);
  });

  it("never reaches the logs: not the number, the code, or Telnyx's words about either", async () => {
    const alex = await signedIn();
    h.telnyx.state.refusals.push(refusal("40310"), refusal("99999"), { status: 500 });
    await givePhone(alex, phoneNumber(1));
    await givePhone(alex, phoneNumber(2));
    await givePhone(alex, phoneNumber(3));
    await minutesPass(61);
    h.telnyx.state.trouble.push("lost_dropped");
    await givePhone(alex);
    const lost = codeTextedTo();
    await enterCode(alex, wrong(lost));
    await givePhone(alex);
    const code = codeTextedTo();
    await enterCode(alex, wrong(code));
    await enterCode(alex, code);
    await givePhone(alex, "not a number 780-555-0199");
    await save(alex);
    await runAt(after(await dueAt(), 1));
    await alex.send("DELETE", "/api/reminders/phone");

    const text = logged.join("\n");
    // The failures were noticed.
    expect(text).toContain("reminders.phone_code_failed");
    expect(text).toContain("sms_refused");
    for (const secret of [
      PHONE,
      "7805550123",
      "5550123",
      phoneNumber(1),
      phoneNumber(2).slice(2),
      "5550199",
      lost,
      code,
      wrong(code),
      "was not sent",
      "socket closed",
    ]) {
      expect(logMentions(secret), secret).toBe(false);
    }
  });
});

describe("the words of a text", () => {
  // As long as an address of ours is likely to be.
  const appUrl = "https://app.kindred-coach-example.com.ca";

  it("fit one text message, in the characters every phone has", () => {
    expect(appUrl).toHaveLength(40);
    for (const kind of ["morning", "evening"] as const) {
      const text = reminderText({ kind, appUrl });
      expect(gsm7Length(text), text).not.toBeNull();
      expect(gsm7Length(text)).toBeLessThanOrEqual(160);
      expect(text).toContain(`${appUrl}/${kind} `);
      expect(text.startsWith(`${SENDER_NAME}: `)).toBe(true);
      expect(text.endsWith(" Reply STOP to stop.")).toBe(true);
    }
    const code = phoneCodeText("012345");
    expect(code).toBe("Kindred Coach: your code is 012345. It expires in 10 minutes.");
    expect(gsm7Length(code)).toBeLessThanOrEqual(160);
  });

  it("say only that a check-in is ready", () => {
    for (const kind of ["morning", "evening"] as const) {
      const text = reminderText({ kind, appUrl });
      // Nothing about how anyone is, and nothing that could only be about one person.
      expect(text).not.toMatch(/mood|medic|symptom|anxi|depress|therap|diagnos|dear |hi /i);
    }
  });

  it("are measured the way a phone measures them", () => {
    expect(gsm7Length("Hello.")).toBe(6);
    // These few take the room of two.
    expect(gsm7Length("[~]")).toBe(6);
    // A curly quote or a long dash is not in the set at all.
    expect(gsm7Length("It’s")).toBeNull();
    expect(gsm7Length("a — b")).toBeNull();
  });
});
