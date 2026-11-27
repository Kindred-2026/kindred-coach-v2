// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Reminders as Loaded, Profile } from "../../src/client/api.ts";
import { Account } from "../../src/client/routes/account.tsx";
import { Reminders } from "../../src/client/routes/reminders.tsx";
import { StopReminders } from "../../src/client/routes/stop-reminders.tsx";
import {
  EMAIL_AGREEMENT_VERSION,
  type EmailReadiness,
  emailAgreement,
  type SmsReadiness,
} from "../../src/shared/reminders.ts";

/*
 * The reminder screens in a browser-like page, with someone ticking boxes and pressing
 * buttons, and a stand-in for the server that answers as each test says.
 *
 * Two things here must never go wrong quietly. Email is switched on only by someone who
 * was shown what they agree to and ticked the box. And the page a "stop these emails"
 * link opens changes nothing until its button is pressed.
 */

const TORONTO = "America/Toronto";
const EDMONTON = "America/Edmonton";
const ADDRESS = "alex@example.com";
const POSTAL_ADDRESS = "123 Example Street, Edmonton AB T5J 0A1";
/** A value of the kind a "stop these emails" link carries. */
const TOKEN = "Zk3_x-".repeat(7);

const PROFILE: Profile = {
  id: "user-1",
  email: ADDRESS,
  emailVerified: true,
  displayName: null,
  timezone: TORONTO,
  region: "ON",
  onboarded: true,
};

const READY: EmailReadiness = { address: ADDRESS, state: "ready", postalAddress: POSTAL_ADDRESS };
/**
 * Text messages are not set up on the copy of the app these tests look at, so the page
 * is what it was before they existed. `reminder-texts.test.tsx` has the rest.
 */
const NO_TEXTS: SmsReadiness = {
  number: null,
  confirmed: false,
  state: "not_set_up",
  from: null,
  postalAddress: null,
};
/** What every save says about text messages when they have never been switched on. */
const TEXTS_OFF = { on: false };

/** What the server says for someone who has never saved a reminder. */
const NEVER_SAVED: Loaded = {
  settings: {
    timeZone: null,
    morning: { on: false, at: "08:00" },
    evening: { on: false, at: "20:00" },
    email: { on: false, stopped: null },
    sms: { on: false, stopped: null },
  },
  email: READY,
  sms: NO_TEXTS,
};
/** Someone in Toronto with a morning reminder, sent by email. */
const BY_EMAIL: Loaded = {
  settings: {
    timeZone: TORONTO,
    morning: { on: true, at: "07:30" },
    evening: { on: false, at: "21:00" },
    email: { on: true, stopped: null },
    sms: { on: false, stopped: null },
  },
  email: READY,
  sms: NO_TEXTS,
};
/** The same person with email switched off. */
const EMAIL_OFF: Loaded = {
  ...BY_EMAIL,
  settings: { ...BY_EMAIL.settings, email: { on: false, stopped: null } },
};

/** How the stand-in server answers. Each test sets what it needs. */
let server: {
  reminders: Loaded;
  /** False to make every read fail, as when the server cannot be reached. */
  reads: boolean;
  /** Status for a save or a stop. "unreachable" for a request that gets no answer. */
  writes: number | "unreachable";
  writeError: { code: string; message: string };
  /** Set to make a save wait until the test lets it go. */
  hold: Promise<void> | null;
};
/** Everything that would change something on the server. */
let sent: { method: string; path: string; body: unknown }[];
/** Every address that was only read. */
let read: string[];
/** What each changing request told the browser to say about the page it came from. */
let referrers: (string | undefined)[];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** The time zone the device is in, as `Intl` reports it to the page. */
let deviceZone: string;
const deviceIn = (zone: string) => {
  deviceZone = zone;
};

beforeEach(() => {
  server = {
    reminders: NEVER_SAVED,
    reads: true,
    writes: 200,
    writeError: { code: "internal_error", message: "Something went wrong on our side." },
    hold: null,
  };
  sent = [];
  read = [];
  referrers = [];
  deviceIn(TORONTO);
  const real = Intl.DateTimeFormat.prototype.resolvedOptions;
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (
    this: Intl.DateTimeFormat,
  ) {
    return { ...real.call(this), timeZone: deviceZone };
  });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input instanceof Request ? input.url : input).replace(
      /^https?:\/\/[^/]+/,
      "",
    );
    const method = init?.method ?? "GET";
    if (method === "GET") {
      read.push(path);
      if (!server.reads) return json({ error: { code: "internal_error", message: "Down." } }, 500);
      if (path === "/api/reminders") return json(server.reminders);
      return json({ error: { code: "not_found", message: "Not found." } }, 404);
    }
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    sent.push({ method, path, body });
    referrers.push(init?.referrerPolicy);
    if (server.hold) await server.hold;
    if (server.writes === "unreachable") throw new TypeError("Failed to fetch");
    if (server.writes !== 200) return json({ error: server.writeError }, server.writes);
    if (path.startsWith("/api/reminders/stop")) return json({ stopped: true });
    // As the real server does: store what was sent, and answer with what is now stored.
    const saved = body as Loaded["settings"];
    server.reminders = {
      ...server.reminders,
      settings: {
        timeZone: saved.timeZone,
        morning: saved.morning,
        evening: saved.evening,
        email: { on: saved.email.on, stopped: null },
        sms: server.reminders.settings.sms,
      },
    };
    return json(server.reminders);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function open(path: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          {/* Open to anyone, as in the app: no signed-in layout around it. */}
          <Route path="/stop-reminders" element={<StopReminders />} />
          <Route element={<Outlet context={PROFILE} />}>
            <Route path="/account" element={<Account />} />
            <Route path="/reminders" element={<Reminders />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const MORNING = "Morning check-in";
const EVENING = "Evening reflection";
const EMAIL_ME = `Email me at ${ADDRESS}`;
const AGREE = "I agree to get these emails";

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const setTime = (label: string, time: string) =>
  fireEvent.change(field(`${label} time`), { target: { value: time } });
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const save = () => press("Save");
/** What a request said about email. */
const emailIn = (request: (typeof sent)[number] | undefined) =>
  (request?.body as { email?: unknown } | undefined)?.email;
/** The body of the only save sent so far. */
const onlySave = () => {
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ method: "PUT", path: "/api/reminders" });
  return sent[0]?.body;
};
const onlyEmail = () => (onlySave() as { email?: unknown } | undefined)?.email;

describe("the reminders page", () => {
  it("opens on the usual times with everything off, in the time zone of the device", async () => {
    open("/reminders");
    expect(screen.getByRole("status").textContent).toBe("Loading…");
    await screen.findByLabelText(MORNING);
    expect(screen.getByRole("heading", { level: 1, name: "Reminders" })).toBeTruthy();
    expect(
      screen.getByText(
        "A nudge at a time you choose, on days you have not done that check-in yet.",
      ),
    ).toBeTruthy();

    expect(field(MORNING).checked).toBe(false);
    expect(field(`${MORNING} time`).value).toBe("08:00");
    expect(field(`${MORNING} time`).type).toBe("time");
    expect(field(EVENING).checked).toBe(false);
    expect(field(`${EVENING} time`).value).toBe("20:00");
    expect(field(EMAIL_ME).checked).toBe(false);
    expect(
      screen.getByText(
        "Times are in Toronto time (America/Toronto), the time zone of this device.",
      ),
    ).toBeTruthy();
    // What is in an email is said before anyone asks for one.
    expect(screen.getByText("Reminder emails never contain anything you wrote.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Switch to/ })).toBeNull();
    expect(sent).toEqual([]);
  });

  it("sends the device's zone with the first save, wherever the device is", async () => {
    deviceIn("America/St_Johns");
    open("/reminders");
    await screen.findByLabelText(MORNING);
    expect(
      screen.getByText(
        "Times are in St Johns time (America/St_Johns), the time zone of this device.",
      ),
    ).toBeTruthy();
    save();
    await screen.findByText("Saved.");
    expect(onlySave()).toEqual({
      timeZone: "America/St_Johns",
      morning: { on: false, at: "08:00" },
      evening: { on: false, at: "20:00" },
      email: { on: false },
      sms: TEXTS_OFF,
    });
    // Now that it is saved, it is simply the zone the times are in.
    expect(screen.getByText("Times are in St Johns time (America/St_Johns).")).toBeTruthy();
  });

  it("says that a reminder with no way to send it will not arrive, and saves it all the same", async () => {
    open("/reminders");
    fireEvent.click(await screen.findByLabelText(MORNING));
    setTime(MORNING, "07:15");
    const warning = screen.getByText(
      "A reminder is switched on, but nothing will be sent until email is switched on too.",
    );
    expect(warning).toBeTruthy();

    save();
    await screen.findByText("Saved.");
    expect(onlySave()).toEqual({
      timeZone: TORONTO,
      morning: { on: true, at: "07:15" },
      evening: { on: false, at: "20:00" },
      email: { on: false },
      sms: TEXTS_OFF,
    });
    // Still true after saving, so still said.
    expect(screen.getByText(/nothing will be sent until email is switched on too/)).toBeTruthy();
    expect(field(MORNING).checked).toBe(true);
    expect(field(`${MORNING} time`).value).toBe("07:15");
  });

  it("says so when email is on but no reminder is", async () => {
    server.reminders = BY_EMAIL;
    open("/reminders");
    const morning = await screen.findByLabelText(MORNING);
    expect(screen.queryByText(/so nothing will be sent/)).toBeNull();
    fireEvent.click(morning);
    expect(
      screen.getByText("Email is switched on, but no reminder is, so nothing will be sent."),
    ).toBeTruthy();
  });

  it("keeps a time that is changed while its reminder is off", async () => {
    server.reminders = BY_EMAIL;
    open("/reminders");
    await screen.findByLabelText(EVENING);
    expect(field(EVENING).checked).toBe(false);
    expect(field(`${EVENING} time`).disabled).toBe(false);
    setTime(EVENING, "22:45");
    save();
    await screen.findByText("Saved.");
    expect(onlySave()).toEqual({
      timeZone: TORONTO,
      morning: { on: true, at: "07:30" },
      evening: { on: false, at: "22:45" },
      email: { on: true },
      sms: TEXTS_OFF,
    });
    expect(field(`${EVENING} time`).value).toBe("22:45");
  });

  it("will not save a reminder that is on with no time, and keeps the old time of one that is off", async () => {
    server.reminders = BY_EMAIL;
    open("/reminders");
    await screen.findByLabelText(MORNING);
    setTime(MORNING, "");
    setTime(EVENING, "");
    save();
    expect(screen.getByRole("alert").textContent).toBe(
      "Choose a time for the morning check-in, or switch it off. Nothing has been saved.",
    );
    expect(sent).toEqual([]);

    // Switched off, it has nothing to be late for: the time it had is kept.
    fireEvent.click(field(MORNING));
    expect(screen.queryByRole("alert")).toBeNull();
    save();
    await screen.findByText("Saved.");
    expect(onlySave()).toEqual({
      timeZone: TORONTO,
      morning: { on: false, at: "07:30" },
      evening: { on: false, at: "21:00" },
      email: { on: true },
      sms: TEXTS_OFF,
    });
    expect(field(`${MORNING} time`).value).toBe("07:30");
    expect(field(`${EVENING} time`).value).toBe("21:00");
  });

  it("cannot be changed while it is being saved, and the confirmation goes when something changes", async () => {
    let letGo = () => {};
    server.hold = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    open("/reminders");
    fireEvent.click(await screen.findByLabelText(MORNING));
    save();
    const busy = await screen.findByRole("button", { name: "Saving…" });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    for (const label of [MORNING, `${MORNING} time`, EVENING, `${EVENING} time`, EMAIL_ME]) {
      expect(field(label).matches(":disabled"), label).toBe(true);
    }
    // A second press while the first is on its way sends nothing more.
    fireEvent.click(busy);

    letGo();
    await screen.findByText("Saved.");
    expect(sent).toHaveLength(1);
    expect(field(MORNING).matches(":disabled")).toBe(false);

    setTime(MORNING, "09:00");
    expect(screen.queryByText("Saved.")).toBeNull();
  });

  it("says so when the settings cannot be loaded, and loads them when asked again", async () => {
    server.reads = false;
    open("/reminders");
    await screen.findByText("We couldn't load your reminders.");
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();

    server.reads = true;
    press("Try again");
    expect((await screen.findByLabelText(`${MORNING} time`)) as HTMLInputElement).toBeTruthy();
    expect(field(`${MORNING} time`).value).toBe("08:00");
  });
});

describe("the time zone", () => {
  it("is not asked about when the device is where the reminders are", async () => {
    server.reminders = BY_EMAIL;
    open("/reminders");
    await screen.findByLabelText(MORNING);
    expect(screen.getByText("Times are in Toronto time (America/Toronto).")).toBeTruthy();
    expect(screen.queryByText(/This device is on/)).toBeNull();
    expect(screen.queryByRole("button", { name: /time$/ })).toBeNull();
  });

  it("stays the saved one when the device is somewhere else, unless the person chooses", async () => {
    server.reminders = BY_EMAIL;
    deviceIn(EDMONTON);
    open("/reminders");
    await screen.findByLabelText(MORNING);
    expect(screen.getByText("Times are in Toronto time (America/Toronto).")).toBeTruthy();
    expect(
      screen.getByText(
        "This device is on Edmonton time (America/Edmonton). Reminders keep to Toronto time unless you switch.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Switch to Edmonton time" })).toBeTruthy();

    // Saved without choosing: the zone does not move.
    setTime(MORNING, "06:00");
    save();
    await screen.findByText("Saved.");
    expect(onlySave()).toMatchObject({ timeZone: TORONTO, morning: { on: true, at: "06:00" } });
    expect(screen.getByText("Times are in Toronto time (America/Toronto).")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Switch to Edmonton time" })).toBeTruthy();
  });

  it("moves to the device's when that is chosen, and can be put back before saving", async () => {
    server.reminders = BY_EMAIL;
    deviceIn(EDMONTON);
    open("/reminders");
    await screen.findByLabelText(MORNING);

    press("Switch to Edmonton time");
    expect(screen.getByText("Times are in Edmonton time (America/Edmonton).")).toBeTruthy();
    expect(
      screen.getByText("Until you save, your reminders stay on Toronto time (America/Toronto)."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Switch to Edmonton time" })).toBeNull();
    // Choosing sends nothing by itself.
    expect(sent).toEqual([]);

    press("Keep Toronto time");
    expect(screen.getByText("Times are in Toronto time (America/Toronto).")).toBeTruthy();
    expect(screen.queryByText(/Until you save/)).toBeNull();

    press("Switch to Edmonton time");
    save();
    await screen.findByText("Saved.");
    expect(onlySave()).toEqual({
      timeZone: EDMONTON,
      // The same times on the clock, now in the new place.
      morning: { on: true, at: "07:30" },
      evening: { on: false, at: "21:00" },
      email: { on: true },
      sms: TEXTS_OFF,
    });
    expect(screen.getByText("Times are in Edmonton time (America/Edmonton).")).toBeTruthy();
    expect(screen.queryByText(/Until you save/)).toBeNull();
    expect(screen.queryByRole("button", { name: /time$/ })).toBeNull();
  });
});

describe("switching email on", () => {
  it("shows what is being agreed to, and is not saved until the box is ticked", async () => {
    server.reminders = EMAIL_OFF;
    open("/reminders");
    const email = await screen.findByLabelText(EMAIL_ME);
    expect(screen.queryByLabelText(AGREE)).toBeNull();

    fireEvent.click(email);
    const wording = emailAgreement(ADDRESS, POSTAL_ADDRESS);
    expect(wording).toHaveLength(5);
    for (const paragraph of wording) expect(screen.getByText(paragraph)).toBeTruthy();
    expect(field(AGREE).checked).toBe(false);

    save();
    expect(screen.getByRole("alert").textContent).toBe(
      "Tick the box to agree to get these emails, or switch email off. Nothing has been saved.",
    );
    expect(screen.queryByText("Saved.")).toBeNull();
    // Refused in the page: the server was not asked.
    expect(sent).toEqual([]);
    // Nothing chosen has been lost.
    expect(field(EMAIL_ME).checked).toBe(true);

    fireEvent.click(field(AGREE));
    expect(screen.queryByRole("alert")).toBeNull();
    save();
    await screen.findByText("Saved.");
    expect(onlySave()).toEqual({
      timeZone: TORONTO,
      morning: { on: true, at: "07:30" },
      evening: { on: false, at: "21:00" },
      email: { on: true, agreedTo: EMAIL_AGREEMENT_VERSION },
      sms: TEXTS_OFF,
    });
  });

  it("sends the agreement once, at the moment of switching on, and not with later saves", async () => {
    server.reminders = EMAIL_OFF;
    open("/reminders");
    fireEvent.click(await screen.findByLabelText(EMAIL_ME));
    fireEvent.click(field(AGREE));
    save();
    await screen.findByText("Saved.");

    // On now, as far as the server is concerned: nothing more to agree to.
    expect(field(EMAIL_ME).checked).toBe(true);
    expect(screen.queryByLabelText(AGREE)).toBeNull();
    expect(screen.queryByText(emailAgreement(ADDRESS, POSTAL_ADDRESS)[0] as string)).toBeNull();

    setTime(MORNING, "06:30");
    save();
    await screen.findByText("Saved.");
    expect(sent.map(emailIn)).toEqual([
      { on: true, agreedTo: EMAIL_AGREEMENT_VERSION },
      { on: true },
    ]);
  });

  it("left on, asks for nothing and sends no agreement", async () => {
    server.reminders = BY_EMAIL;
    open("/reminders");
    await screen.findByLabelText(EMAIL_ME);
    expect(field(EMAIL_ME).checked).toBe(true);
    expect(screen.queryByLabelText(AGREE)).toBeNull();
    save();
    await screen.findByText("Saved.");
    expect(onlyEmail()).toEqual({ on: true });
  });

  it("switched off, sends only that, and asks afresh if it is switched on again", async () => {
    server.reminders = BY_EMAIL;
    open("/reminders");
    fireEvent.click(await screen.findByLabelText(EMAIL_ME));
    // Off and on again before saving is no change, so there is nothing to agree to.
    fireEvent.click(field(EMAIL_ME));
    expect(screen.queryByLabelText(AGREE)).toBeNull();
    fireEvent.click(field(EMAIL_ME));
    save();
    await screen.findByText("Saved.");
    expect(onlyEmail()).toEqual({ on: false });

    // Now it is off on the server, switching on is agreeing again. A tick does not
    // outlast the switch being turned off.
    fireEvent.click(field(EMAIL_ME));
    fireEvent.click(field(AGREE));
    fireEvent.click(field(EMAIL_ME));
    fireEvent.click(field(EMAIL_ME));
    expect(field(AGREE).checked).toBe(false);
    save();
    expect(screen.getByRole("alert").textContent).toMatch(/^Tick the box/);
    expect(sent).toHaveLength(1);
  });

  it.each([
    [
      "no_address",
      null,
      "Email me",
      "Your account has no email address, so reminders cannot be emailed to you.",
    ],
    [
      "unconfirmed",
      ADDRESS,
      EMAIL_ME,
      "Your email address has not been confirmed yet. Confirm it using the message we sent when you signed up, then sign out and sign in again.",
    ],
    ["not_set_up", ADDRESS, EMAIL_ME, "Email reminders are not available yet."],
  ] as const)(
    "cannot be done when email is %s, and the page says why",
    async (state, address, label, why) => {
      server.reminders = {
        settings: EMAIL_OFF.settings,
        email: { address, state, postalAddress: state === "not_set_up" ? null : POSTAL_ADDRESS },
        sms: NO_TEXTS,
      };
      open("/reminders");
      const email = (await screen.findByLabelText(label)) as HTMLInputElement;
      expect(email.checked).toBe(false);
      expect(email.disabled).toBe(true);
      expect(screen.getByText(why)).toBeTruthy();
      // The reason is read out with the control it explains.
      expect(email.getAttribute("aria-describedby")).toBe(screen.getByText(why).id);

      fireEvent.click(email);
      expect(email.checked).toBe(false);
      expect(screen.queryByLabelText(AGREE)).toBeNull();

      // The times can still be saved.
      setTime(MORNING, "06:15");
      save();
      await screen.findByText("Saved.");
      expect(onlySave()).toMatchObject({
        morning: { on: true, at: "06:15" },
        email: { on: false },
      });
    },
  );

  it("can still be switched off when the address has stopped being usable", async () => {
    server.reminders = { ...BY_EMAIL, email: { ...READY, state: "unconfirmed" } };
    open("/reminders");
    const email = (await screen.findByLabelText(EMAIL_ME)) as HTMLInputElement;
    expect(email.checked).toBe(true);
    expect(email.disabled).toBe(false);
    expect(screen.getByText(/has not been confirmed yet/)).toBeTruthy();

    fireEvent.click(email);
    expect(email.checked).toBe(false);
    // And not back on: there is nowhere to send to.
    expect(email.disabled).toBe(true);
    save();
    await screen.findByText("Saved.");
    expect(onlyEmail()).toEqual({ on: false });
  });
});

describe("email reminders that were switched off from outside the page", () => {
  it("by the link in an email: the page says so", async () => {
    server.reminders = {
      ...EMAIL_OFF,
      settings: { ...EMAIL_OFF.settings, email: { on: false, stopped: "link" } },
    };
    open("/reminders");
    await screen.findByLabelText(EMAIL_ME);
    expect(
      screen.getByText(
        "Email reminders were switched off using the link in an email. You can switch them back on here.",
      ),
    ).toBeTruthy();
    expect(field(EMAIL_ME).checked).toBe(false);
    expect(field(EMAIL_ME).disabled).toBe(false);
  });

  it("by us, because email could not be delivered: the page says so and names the address", async () => {
    server.reminders = {
      ...EMAIL_OFF,
      settings: { ...EMAIL_OFF.settings, email: { on: false, stopped: "undeliverable" } },
    };
    open("/reminders");
    await screen.findByLabelText(EMAIL_ME);
    const said = screen.getByText(
      `We could not deliver email to ${ADDRESS}, so email reminders were switched off. If that address is working again, you can switch them back on.`,
    );
    expect(said).toBeTruthy();

    // Switching back on is agreeing again. Once saved, the notice has had its say.
    fireEvent.click(field(EMAIL_ME));
    fireEvent.click(field(AGREE));
    save();
    await screen.findByText("Saved.");
    expect(onlyEmail()).toEqual({
      on: true,
      agreedTo: EMAIL_AGREEMENT_VERSION,
    });
    expect(screen.queryByText(/We could not deliver email/)).toBeNull();
  });

  it("says nothing of the kind when nothing of the kind happened", async () => {
    server.reminders = EMAIL_OFF;
    open("/reminders");
    await screen.findByLabelText(EMAIL_ME);
    expect(screen.queryByText(/were switched off/)).toBeNull();
  });
});

describe("a save that does not work", () => {
  /** Changes every kind of thing on the page, then presses Save. */
  async function changeEverythingAndSave() {
    server.reminders = EMAIL_OFF;
    deviceIn(EDMONTON);
    open("/reminders");
    fireEvent.click(await screen.findByLabelText(EVENING));
    setTime(MORNING, "05:45");
    setTime(EVENING, "23:10");
    press("Switch to Edmonton time");
    fireEvent.click(field(EMAIL_ME));
    fireEvent.click(field(AGREE));
    save();
  }
  function nothingIsLost() {
    expect(field(MORNING).checked).toBe(true);
    expect(field(`${MORNING} time`).value).toBe("05:45");
    expect(field(EVENING).checked).toBe(true);
    expect(field(`${EVENING} time`).value).toBe("23:10");
    expect(screen.getByText("Times are in Edmonton time (America/Edmonton).")).toBeTruthy();
    expect(field(EMAIL_ME).checked).toBe(true);
    expect(field(AGREE).checked).toBe(true);
    expect(screen.queryByText("Saved.")).toBeNull();
    expect(field(MORNING).matches(":disabled")).toBe(false);
  }

  it("shows what the server said and loses nothing, so that pressing Save again is enough", async () => {
    server.writes = 400;
    server.writeError = { code: "invalid_request", message: "Check the times and try again." };
    await changeEverythingAndSave();
    expect((await screen.findByRole("alert")).textContent).toBe("Check the times and try again.");
    nothingIsLost();

    server.writes = 200;
    save();
    await screen.findByText("Saved.");
    expect(screen.queryByRole("alert")).toBeNull();
    const everything = {
      timeZone: EDMONTON,
      morning: { on: true, at: "05:45" },
      evening: { on: true, at: "23:10" },
      email: { on: true, agreedTo: EMAIL_AGREEMENT_VERSION },
      sms: TEXTS_OFF,
    };
    expect(sent.map((request) => request.body)).toEqual([everything, everything]);
  });

  it("says the server could not be reached, and loses nothing", async () => {
    server.writes = "unreachable";
    await changeEverythingAndSave();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "We couldn't reach Kindred Coach, so this was not saved. Check your connection and try again.",
    );
    nothingIsLost();
  });

  it("offers the way back in to someone who has been signed out", async () => {
    server.writes = 401;
    server.writeError = { code: "unauthenticated", message: "Sign in to continue." };
    await changeEverythingAndSave();
    await screen.findByText(/You have been signed out, so this was not saved/);
    expect(screen.getByRole("link", { name: "Sign in again" })).toBeTruthy();
    nothingIsLost();
  });

  it("reads the settings again when the server knows something the page did not", async () => {
    server.reminders = BY_EMAIL;
    open("/reminders");
    await screen.findByLabelText(EMAIL_ME);
    expect(screen.queryByLabelText(AGREE)).toBeNull();

    // The link in a reminder is used, on a phone say, while this page sits open.
    server.reminders = {
      ...EMAIL_OFF,
      settings: { ...EMAIL_OFF.settings, email: { on: false, stopped: "link" } },
    };
    server.writes = 409;
    server.writeError = {
      code: "agreement_needed",
      message: "Read how email reminders work and agree before switching them on.",
    };
    setTime(MORNING, "06:50");
    save();
    await screen.findByText("Read how email reminders work and agree before switching them on.");
    expect(emailIn(sent[0])).toEqual({ on: true });

    // The page now shows what happened and asks for what is needed. The time typed is kept.
    expect(screen.getByText(/switched off using the link in an email/)).toBeTruthy();
    expect(field(AGREE).checked).toBe(false);
    expect(field(`${MORNING} time`).value).toBe("06:50");

    server.writes = 200;
    fireEvent.click(field(AGREE));
    save();
    await screen.findByText("Saved.");
    expect(sent[1]?.body).toEqual({
      timeZone: TORONTO,
      morning: { on: true, at: "06:50" },
      evening: { on: false, at: "21:00" },
      email: { on: true, agreedTo: EMAIL_AGREEMENT_VERSION },
      sms: TEXTS_OFF,
    });
    expect(sent).toHaveLength(2);
  });
});

describe("the account page", () => {
  it("has a short section about reminders that leads to their page", async () => {
    open("/account");
    expect(screen.getByRole("heading", { level: 2, name: "Reminders" })).toBeTruthy();
    expect(
      screen.getByText("A nudge at a time you choose, on days you have not done a check-in yet."),
    ).toBeTruthy();
    const link = screen.getByRole("link", { name: "Choose your reminders" });
    expect(link.getAttribute("href")).toBe("/reminders");

    fireEvent.click(link);
    expect(await screen.findByRole("heading", { level: 1, name: "Reminders" })).toBeTruthy();
    await screen.findByLabelText(MORNING);
    expect(screen.getByRole("link", { name: "Back to Account" }).getAttribute("href")).toBe(
      "/account",
    );
  });
});

describe("the page a 'stop these emails' link opens", () => {
  const STOP = { method: "POST", path: `/api/reminders/stop?t=${TOKEN}`, body: null };
  /** Long enough for anything the page set off on opening to have happened. */
  const aMoment = () => new Promise((resolve) => setTimeout(resolve, 50));

  it("changes nothing when it is opened: it asks, with one button", async () => {
    open(`/stop-reminders?t=${TOKEN}`);
    expect(screen.getByRole("heading", { level: 1, name: "Stop reminder emails?" })).toBeTruthy();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Stop reminder emails" })).toBeTruthy();
    await aMoment();
    // A mail scanner that opens the link gets this far and no further.
    expect(sent).toEqual([]);
    // Nor does it ask who is signed in: it works the same for anyone.
    expect(read).toEqual([]);
  });

  it("sends the one request when the button is pressed, and says email reminders are off", async () => {
    let letGo = () => {};
    server.hold = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    open(`/stop-reminders?t=${TOKEN}`);
    const button = screen.getByRole("button", { name: "Stop reminder emails" });
    // An impatient double tap, and another once the button shows it is busy.
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole("button", { name: "Stopping…" }));
    letGo();

    expect(
      await screen.findByRole("heading", { level: 1, name: "Email reminders are off." }),
    ).toBeTruthy();
    expect(
      screen.getByText("To switch them back on, sign in and open Reminders, on the Account page."),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Reminders" }).getAttribute("href")).toBe(
      "/reminders",
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(sent).toEqual([STOP]);
    expect(read).toEqual([]);
  });

  it("says a link the server does not know is not one of ours, and what to do instead", async () => {
    server.writes = 404;
    server.writeError = { code: "not_found", message: "That link is not one of ours." };
    open(`/stop-reminders?t=${TOKEN}`);
    press("Stop reminder emails");
    expect(
      await screen.findByRole("heading", { level: 1, name: "This link is not one of ours" }),
    ).toBeTruthy();
    expect(screen.getByText(/Nothing has been changed\./)).toBeTruthy();
    expect(
      screen.getByText(/sign in and switch them off in Reminders, on the Account page\./),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Sign in and open Reminders" }).getAttribute("href"),
    ).toBe("/reminders");
    // Pressing again would get the same answer, so it is not offered.
    expect(screen.queryByRole("button")).toBeNull();
    expect(sent).toEqual([STOP]);
  });

  it("says the same, without asking the server, for a link with no value or a mangled one", async () => {
    const mangled = [
      "/stop-reminders",
      "/stop-reminders?t=",
      "/stop-reminders?t=short",
      `/stop-reminders?t=${"a".repeat(31)}`,
      `/stop-reminders?t=${"a".repeat(101)}`,
      `/stop-reminders?t=${TOKEN}%00`,
      `/stop-reminders?t=${TOKEN.slice(0, 40)}/..`,
      `/stop-reminders?token=${TOKEN}`,
    ];
    for (const address of mangled) {
      open(address);
      expect(
        screen.getByRole("heading", { level: 1, name: "This link is not one of ours" }),
        address,
      ).toBeTruthy();
      expect(screen.getByRole("link", { name: "Sign in and open Reminders" })).toBeTruthy();
      expect(screen.queryByRole("button"), address).toBeNull();
      await aMoment();
      cleanup();
    }
    expect(sent).toEqual([]);
    expect(read).toEqual([]);
  });

  it("says it did not work when the server cannot be reached, and tries again when asked", async () => {
    server.writes = "unreachable";
    open(`/stop-reminders?t=${TOKEN}`);
    press("Stop reminder emails");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "That did not work, so nothing has changed. Check your connection and try again.",
    );
    // Still the question, and still not "off".
    expect(screen.getByRole("heading", { level: 1, name: "Stop reminder emails?" })).toBeTruthy();
    expect(screen.queryByText("Email reminders are off.")).toBeNull();
    expect(sent).toEqual([STOP]);

    server.writes = 200;
    press("Try again");
    await screen.findByRole("heading", { level: 1, name: "Email reminders are off." });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(sent).toEqual([STOP, STOP]);
  });

  it("says it did not work when the server fails, and does not call the link a bad one", async () => {
    server.writes = 500;
    open(`/stop-reminders?t=${TOKEN}`);
    press("Stop reminder emails");
    await screen.findByText(/That did not work, so nothing has changed/);
    expect(screen.queryByText("This link is not one of ours")).toBeNull();
    await waitFor(() => expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy());
    expect(sent).toEqual([STOP]);
  });
});

describe("what an independent review found in the reminder screens", () => {
  it("sends one save when Save is pressed twice before the page has drawn it as busy", async () => {
    let letGo: () => void = () => undefined;
    server.hold = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    open("/reminders");
    fireEvent.click(await screen.findByLabelText(MORNING));
    // Two presses with nothing in between: the page gets no chance to draw the
    // button as busy, which is what a fast double tap does on a slow phone.
    const form = screen.getByRole("button", { name: "Save" }).closest("form");
    if (!form) throw new Error("expected the form");
    act(() => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    letGo();
    await screen.findByText("Saved.");
    expect(sent).toHaveLength(1);

    // And the guard lets go afterwards: a later save still goes.
    setTime(MORNING, "09:15");
    save();
    await waitFor(() => expect(sent).toHaveLength(2));
  });

  it("asks for a reload, and takes the tick back, when the wording has changed since the page loaded", async () => {
    server.reminders = EMAIL_OFF;
    server.writes = 409;
    server.writeError = {
      code: "agreement_needed",
      message: "Read how email reminders work and agree before switching them on.",
    };
    open("/reminders");
    fireEvent.click(await screen.findByLabelText(EMAIL_ME));
    fireEvent.click(field(AGREE));
    save();

    const alert = await screen.findByText(/The wording for email reminders has changed/);
    expect(alert.getAttribute("role")).toBe("alert");
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    // The old wording is no longer shown as agreed to, and the server's own message,
    // which would send the person round in a circle, is not shown.
    expect(field(AGREE).checked).toBe(false);
    expect(screen.queryByText(server.writeError.message)).toBeNull();
    expect(onlyEmail()).toEqual({ on: true, agreedTo: EMAIL_AGREEMENT_VERSION });
  });

  it("uses UTC when the device gives a time zone nobody knows", async () => {
    deviceIn("Mars/Olympus_Mons");
    open("/reminders");
    fireEvent.click(await screen.findByLabelText(MORNING));
    expect(screen.getByText(/Times are in UTC time/)).toBeTruthy();
    save();
    await screen.findByText("Saved.");
    expect(onlySave()).toMatchObject({ timeZone: "UTC" });
  });

  it("keeps the keyboard somewhere, and says the new zone aloud, when the zone is switched", async () => {
    server.reminders = BY_EMAIL;
    deviceIn(EDMONTON);
    open("/reminders");
    await screen.findByLabelText(MORNING);
    press("Switch to Edmonton time");

    const lines = screen.getByText("Times are in Edmonton time (America/Edmonton).").parentElement;
    expect(lines?.getAttribute("role")).toBe("status");
    expect(document.activeElement).toBe(lines);
  });

  it("moves to the result, and says it aloud, once reminder emails are stopped", async () => {
    open(`/stop-reminders?t=${TOKEN}`);
    press("Stop reminder emails");
    const done = await screen.findByRole("heading", { name: "Email reminders are off." });
    expect(document.activeElement).toBe(done);
    expect(done.closest('[role="status"]')).not.toBeNull();
  });

  it("stops reminder emails without telling the server's logs which page asked", async () => {
    open(`/stop-reminders?t=${TOKEN}`);
    press("Stop reminder emails");
    await screen.findByRole("heading", { name: "Email reminders are off." });
    expect(sent).toHaveLength(1);
    expect(referrers).toEqual(["no-referrer"]);
  });
});
