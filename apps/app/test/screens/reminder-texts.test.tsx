// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Reminders as Loaded } from "../../src/client/api.ts";
import { Reminders } from "../../src/client/routes/reminders.tsx";
import { toE164 } from "../../src/shared/phone.ts";
import {
  EMAIL_AGREEMENT_VERSION,
  PHONE_CODE_MINUTES,
  type ReminderSettings,
  SMS_AGREEMENT_VERSION,
  type SmsReadiness,
  smsAgreement,
} from "../../src/shared/reminders.ts";

/*
 * The text message part of the Reminders page in a browser-like page, with someone
 * typing a number and a code and pressing buttons, and a stand-in for the server that
 * answers as each test says.
 *
 * What must never go wrong quietly here: texts are switched on only by someone who
 * confirmed their number, was shown what they agree to and ticked the box; a step with
 * the number never saves, or loses, anything else on the page; and the number and the
 * code go nowhere but the body of a request.
 */

const TORONTO = "America/Toronto";
const ADDRESS = "alex@example.com";
const POSTAL_ADDRESS = "123 Example Street, Edmonton AB T5J 0A1";

/** The person's phone, as the server stores it, as they type it and as the page shows it. */
const NUMBER = "+17805550123";
const TYPED = "(780) 555 0123";
const SHOWN = "780-555-0123";
/** Another phone of theirs, as the page shows it. */
const OTHER_SHOWN = "416-555-0199";
/** The number our texts come from. */
const FROM = "+18335550100";
const FROM_SHOWN = "833-555-0100";
const CODE = "482913";

const SETTINGS: ReminderSettings = {
  timeZone: TORONTO,
  morning: { on: true, at: "07:30" },
  evening: { on: false, at: "21:00" },
  email: { on: false, stopped: null },
  sms: { on: false, stopped: null },
};
const texts = (
  state: SmsReadiness["state"],
  number: string | null,
  setUp = state !== "not_set_up",
): SmsReadiness => ({
  number,
  confirmed: state === "ready",
  state,
  from: setUp ? FROM : null,
  postalAddress: setUp ? POSTAL_ADDRESS : null,
});
const loaded = (sms: SmsReadiness, settings: Partial<ReminderSettings> = {}): Loaded => ({
  settings: { ...SETTINGS, ...settings },
  email: { address: ADDRESS, state: "ready", postalAddress: POSTAL_ADDRESS },
  sms,
});

/** Text messages are not set up on this copy of the app. */
const NOT_SET_UP = loaded(texts("not_set_up", null));
/** Someone who has given no number. */
const NO_NUMBER = loaded(texts("no_phone", null));
/** A number given, and its code not yet entered. */
const UNCONFIRMED = loaded(texts("unconfirmed", NUMBER));
/** A confirmed number, with texts off. */
const CONFIRMED = loaded(texts("ready", NUMBER));
/** A confirmed number, with texts on. */
const TEXTS_ON = loaded(texts("ready", NUMBER), { sms: { on: true, stopped: null } });

type Refusal =
  /** `stored`: the server did what was asked before it failed to answer properly. */
  | { status: number; code: string; message: string; stored?: true }
  /** The request never arrived. */
  | "unreachable"
  /** It arrived and was acted on, and only the answer never came back. */
  | "lost";

/** What the real server says, word for word (`src/worker/routes/reminders.ts`). */
const SAYS = {
  noNumber: { status: 400, code: "invalid_number", message: "Enter a mobile phone number." },
  notANumber: {
    status: 400,
    code: "invalid_number",
    message: "Enter a Canadian or US mobile number, with its area code.",
  },
  notAvailable: {
    status: 409,
    code: "sms_unavailable",
    message: "Text message reminders are not available yet.",
  },
  tooMany: {
    status: 429,
    code: "too_many_codes",
    message: "Too many codes have been sent. Wait a while before asking for another.",
  },
  notSent: {
    status: 502,
    code: "sms_failed",
    message:
      "We could not send the text just now. The problem is on our side, not with your number. Please try again later.",
  },
  noCode: { status: 400, code: "invalid_request", message: "Enter the code from the text." },
  notSixDigits: {
    status: 400,
    code: "invalid_request",
    message: "Enter the 6 digits from the text.",
  },
  wrongCode: {
    status: 400,
    code: "wrong_code",
    message: "That is not the code. Check the text and try again.",
  },
  tooManyTries: {
    status: 409,
    code: "code_expired",
    message: "That code has been tried too many times. Ask for a new one.",
  },
  codeExpired: {
    status: 409,
    code: "code_expired",
    message: "That code no longer works. Ask for a new one.",
  },
  agreeToEmail: {
    status: 409,
    code: "agreement_needed",
    message: "Read how email reminders work and agree before switching them on.",
  },
  agreeToTexts: {
    status: 409,
    code: "sms_agreement_needed",
    message: "Read how text message reminders work and agree before switching them on.",
  },
  numberChanged: {
    status: 409,
    code: "sms_number_changed",
    message:
      "Your mobile number has changed. Read how text message reminders work again and agree.",
  },
  addANumber: {
    status: 409,
    code: "sms_unavailable",
    message: "Add your mobile number and confirm it, then switch text message reminders on.",
  },
  confirmFirst: {
    status: 409,
    code: "sms_unavailable",
    message:
      "Your phone number has not been confirmed yet. Enter the code we texted to it, then switch text message reminders on.",
  },
  emailNotAvailable: {
    status: 409,
    code: "email_unavailable",
    message: "Email reminders are not available yet.",
  },
  signedOut: { status: 401, code: "unauthenticated", message: "Sign in to continue." },
  broken: { status: 500, code: "internal_error", message: "Something went wrong on our side." },
  /** The same, from a request that failed only after it had done what was asked. */
  brokenAfterwards: {
    status: 500,
    code: "internal_error",
    message: "Something went wrong on our side.",
    stored: true,
  },
} satisfies Record<string, Refusal>;

const SAVE = "PUT /api/reminders";
const GIVE = "PUT /api/reminders/phone";
const CONFIRM = "POST /api/reminders/phone/confirm";
const REMOVE = "DELETE /api/reminders/phone";

/** How the stand-in server answers. Each test sets what it needs. */
let server: {
  reminders: Loaded;
  /** False to make every read fail, as when the server cannot be reached. */
  reads: boolean;
  /** A kind of request, such as `GIVE`, that is refused, and how. */
  refuse: Record<string, Refusal | undefined>;
  /** Set to make a request that changes something wait until the test lets it go. */
  hold: Promise<void> | null;
  /** The same for a request that only reads. */
  holdReads: Promise<void> | null;
};
/** Everything that would change something on the server. */
let sent: { method: string; path: string; body: unknown }[];
/** Every address that was only read. */
let read: string[];
/** Everything the page wrote to the browser's console. */
let logged: unknown[][];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  server = { reminders: NO_NUMBER, reads: true, refuse: {}, hold: null, holdReads: null };
  sent = [];
  read = [];
  logged = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...said: unknown[]) => {
      logged.push(said);
    });
  }
  const real = Intl.DateTimeFormat.prototype.resolvedOptions;
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (
    this: Intl.DateTimeFormat,
  ) {
    return { ...real.call(this), timeZone: TORONTO };
  });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input instanceof Request ? input.url : input).replace(
      /^https?:\/\/[^/]+/,
      "",
    );
    const method = init?.method ?? "GET";
    if (method === "GET") {
      read.push(path);
      if (server.holdReads) await server.holdReads;
      if (!server.reads) return json({ error: { code: "internal_error", message: "Down." } }, 500);
      if (path === "/api/reminders") return json(server.reminders);
      return json({ error: { code: "not_found", message: "Not found." } }, 404);
    }
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    sent.push({ method, path, body });
    if (server.hold) await server.hold;
    const kind = `${method} ${path}`;
    const refusal = server.refuse[kind];
    if (refusal === "unreachable") throw new TypeError("Failed to fetch");

    // As the real server does: store what was sent, and answer with what is now stored.
    const { settings, sms } = server.reminders;
    const acted = refusal === undefined || refusal === "lost" || refusal.stored === true;
    if (kind === GIVE) {
      // The number is stored, waiting for its code, before the text is handed over. So
      // it is stored even when the text then cannot be sent (502).
      if (acted || refusal.status === 502) {
        const number = toE164((body as { number: string }).number);
        if (number === null) throw new Error("The real server would refuse that number.");
        server.reminders = {
          ...server.reminders,
          settings: {
            ...settings,
            sms: { on: false, stopped: number === sms.number ? settings.sms.stopped : null },
          },
          sms: { ...sms, number, confirmed: false, state: "unconfirmed" },
        };
      }
    } else if (!acted) {
      // Refused, and nothing stored.
    } else if (kind === CONFIRM) {
      server.reminders = {
        ...server.reminders,
        sms: { ...sms, confirmed: true, state: "ready" },
      };
    } else if (kind === REMOVE) {
      server.reminders = {
        ...server.reminders,
        settings: { ...settings, sms: { on: false, stopped: null } },
        sms: {
          ...sms,
          number: null,
          confirmed: false,
          state: sms.state === "not_set_up" ? "not_set_up" : "no_phone",
        },
      };
    } else if (kind === SAVE) {
      const saved = body as {
        timeZone: string;
        morning: ReminderSettings["morning"];
        evening: ReminderSettings["evening"];
        email: { on: boolean };
        sms: { on: boolean; agreedTo?: string; number?: string };
      };
      server.reminders = {
        ...server.reminders,
        settings: {
          timeZone: saved.timeZone,
          morning: saved.morning,
          evening: saved.evening,
          email: { on: saved.email.on, stopped: null },
          // The notice about texts stays until they are switched back on.
          sms: { on: saved.sms.on, stopped: saved.sms.on ? null : settings.sms.stopped },
        },
      };
    } else {
      throw new Error(`The stand-in server does not know ${kind}.`);
    }
    if (refusal === "lost") throw new TypeError("Failed to fetch");
    if (refusal !== undefined) {
      return json({ error: { code: refusal.code, message: refusal.message } }, refusal.status);
    }
    return json(server.reminders);
  });
});

afterEach(() => {
  // Wherever a test went, the number and the code were never in an address, and the
  // page wrote nothing at all to the console: not them, and no complaint from React
  // about how the page is put together either.
  const digits = /555.?01|482913/;
  for (const address of [...read, ...sent.map((request) => request.path)]) {
    expect(address).not.toMatch(digits);
    expect(address).not.toContain("?");
  }
  expect(logged).toEqual([]);
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Opens the page and waits for the text message part to be there. */
async function open(reminders: Loaded) {
  server.reminders = reminders;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/reminders"]}>
        <Routes>
          <Route path="/reminders" element={<Reminders />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByRole("heading", { level: 2, name: "By text message" });
}

const MORNING = "Morning check-in";
const EMAIL_ME = `Email me at ${ADDRESS}`;
const TEXT_ME = `Text me at ${SHOWN}`;
const AGREE = "I agree to get these texts";
const AGREE_TO_EMAIL = "I agree to get these emails";
const NUMBER_LABEL = "Mobile number";
const NEW_NUMBER_LABEL = "New mobile number";
const CODE_LABEL = "Code from the text";
const HINT =
  "A Canadian or US mobile number. We will text a code to it, to check that the phone is yours. Message and data rates may apply.";
const UNREACHABLE = "We couldn't reach Kindred Coach. Check your connection and try again.";
/** What the code step says, always, about a text that does not arrive. */
const noText = (shown: string = SHOWN) =>
  `If no text arrives, check that ${shown} is a mobile number and is right. If it is not, use a different number. If that phone has ever replied STOP to our texts, text START to ${FROM_SHOWN} from it, then ask for a new code.`;

const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const press = (name: string) => fireEvent.click(button(name));
const type = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } });
const setTime = (label: string, time: string) => type(`${label} time`, time);
const save = () => press("Save");
/** The part of the page under one of its headings. */
const under = (heading: string) => {
  const section = screen.getByRole("heading", { level: 2, name: heading }).closest("section");
  if (!section) throw new Error(`expected a section under ${heading}`);
  return within(section);
};
const byText = () => under("By text message");
/** The page's own form: the one Save belongs to. */
const pageForm = () => {
  const form = button("Save").form;
  if (!form) throw new Error("expected Save to belong to a form");
  return form;
};
/**
 * What a browser does when Enter is pressed in a field: the form the field belongs to
 * is submitted through its first submit button, unless that button cannot be pressed.
 */
function pressEnterIn(input: HTMLInputElement) {
  const form = input.form;
  if (!form) throw new Error("expected the field to belong to a form");
  const first = Array.from(
    document.querySelectorAll<HTMLButtonElement>('button[type="submit"]'),
  ).find((candidate) => candidate.form === form);
  if (!first) throw new Error("expected the form to have a button");
  if (first.matches(":disabled")) return;
  fireEvent.submit(form);
}
/** Waits for the words, said the way a problem is: aloud, at once. */
const alertSaying = async (words: string) => {
  const said = await screen.findByText(words);
  expect(said.closest('[role="alert"]'), words).not.toBeNull();
  return said;
};
/**
 * Waits until focus is on the problem, wherever the page has drawn it by then: it is
 * drawn afresh, beside the step now showing, once the page has read where things stand.
 */
const focusOnProblem = (problem: HTMLElement) =>
  waitFor(() => {
    const drawn = screen.getByText(problem.textContent as string).closest("[tabindex]");
    expect(drawn).not.toBeNull();
    expect(document.activeElement).toBe(drawn);
  });
/** The line that says where the number stands. Focus moves to it after a step. */
const standing = (words: string) => {
  const line = screen.getByText(words).closest('[role="status"]');
  expect(line, words).not.toBeNull();
  return line;
};
/** The helplines, when the page is showing them. */
const helplines = () => screen.queryByRole("region", { name: "Crisis support" });
/** What a request said about text messages. */
const textsIn = (request: (typeof sent)[number] | undefined) =>
  (request?.body as { sms?: unknown } | undefined)?.sms;
const saves = () => sent.filter((request) => `${request.method} ${request.path}` === SAVE);
/** A request held back until the test lets it go. */
function holdRequests() {
  let letGo: () => void = () => undefined;
  server.hold = new Promise<void>((resolve) => {
    letGo = resolve;
  });
  return () => {
    server.hold = null;
    letGo();
  };
}

describe("where text messages are not set up", () => {
  it("says they are not available yet, offers nothing else, and leaves the page as it was", async () => {
    await open(NOT_SET_UP);
    const part = byText();
    expect(part.getByText("Text message reminders are not available yet.")).toBeTruthy();
    expect(part.queryAllByRole("textbox")).toEqual([]);
    expect(part.queryAllByRole("button")).toEqual([]);
    expect(part.queryAllByRole("checkbox")).toEqual([]);
    expect(part.queryByText(/never contain anything you wrote/)).toBeNull();
    expect(screen.queryByLabelText(NUMBER_LABEL)).toBeNull();

    // The words about email are the ones the page had before text messages existed.
    expect(
      screen.getByText(
        "A reminder is switched on, but nothing will be sent until email is switched on too.",
      ),
    ).toBeTruthy();
    setTime(MORNING, "06:10");
    save();
    await screen.findByText("Saved.");
    expect(sent).toEqual([
      {
        method: "PUT",
        path: "/api/reminders",
        body: {
          timeZone: TORONTO,
          morning: { on: true, at: "06:10" },
          evening: { on: false, at: "21:00" },
          email: { on: false },
          sms: { on: false },
        },
      },
    ]);
  });

  it("still lets someone who had a number and texts on remove the one and switch the other off", async () => {
    await open(
      loaded(texts("not_set_up", NUMBER), { sms: { on: true, stopped: "undeliverable" } }),
    );
    const part = byText();
    expect(part.getByText("Text message reminders are not available yet.")).toBeTruthy();
    expect(part.getByText(`Your mobile number is ${SHOWN}.`)).toBeTruthy();
    // No new number, no code and no notice about one that cannot be used anyway.
    expect(part.queryAllByRole("textbox")).toEqual([]);
    expect(part.getAllByRole("button").map((each) => each.textContent)).toEqual([
      "Remove this number",
    ]);
    expect(part.queryByRole("note")).toBeNull();

    const texting = field(TEXT_ME);
    expect(texting.checked).toBe(true);
    fireEvent.click(texting);
    // And not back on: there is no way to send.
    expect(texting.disabled).toBe(true);
    save();
    await screen.findByText("Saved.");
    expect(textsIn(sent[0])).toEqual({ on: false });

    press("Remove this number");
    press("Remove");
    await screen.findByText(
      "Your number has been removed. Text message reminders are not available yet.",
    );
    expect(sent[1]).toEqual({ method: "DELETE", path: "/api/reminders/phone", body: null });
    expect(byText().queryAllByRole("button")).toEqual([]);
  });
});

describe("giving a number", () => {
  it("asks for a mobile number, and says before the button is pressed what pressing it does", async () => {
    await open(NO_NUMBER);
    expect(byText().getByText("Reminder texts never contain anything you wrote.")).toBeTruthy();
    const number = field(NUMBER_LABEL);
    expect(number.type).toBe("tel");
    expect(number.getAttribute("autocomplete")).toBe("tel");
    expect(number.getAttribute("inputmode")).toBe("tel");
    // A text will be sent, and it may cost them: read out with the field.
    const hint = screen.getByText(HINT);
    expect(number.getAttribute("aria-describedby")).toBe(hint.id);
    expect(number.getAttribute("aria-invalid")).toBe("false");
    expect(button("Text me a code").disabled).toBe(false);
    // Nothing to switch on until a number is confirmed, and no code to enter yet.
    expect(byText().queryAllByRole("checkbox")).toEqual([]);
    expect(screen.queryByLabelText(CODE_LABEL)).toBeNull();
    expect(byText().queryByRole("note")).toBeNull();
    expect(sent).toEqual([]);
  });

  it("sends the number as it was typed, then asks for the code and moves there", async () => {
    await open(NO_NUMBER);
    type(NUMBER_LABEL, TYPED);
    const letGo = holdRequests();
    press("Text me a code");
    const busy = await screen.findByRole("button", { name: "Sending…" });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    letGo();

    const line = standing(
      (await screen.findByText(`We texted a code to ${SHOWN}.`)).textContent as string,
    );
    expect(document.activeElement).toBe(line);
    expect(sent).toEqual([
      { method: "PUT", path: "/api/reminders/phone", body: { number: TYPED } },
    ]);
    // The code step, with the number shown back.
    expect(field(CODE_LABEL).value).toBe("");
    expect(screen.queryByLabelText(NUMBER_LABEL)).toBeNull();
    // The server answers this way too when that phone has replied STOP to our texts,
    // or cannot be texted at all: it does not say which to someone who has not shown
    // the phone is theirs. So what to do when no text comes is in plain view, always,
    // and not kept for a failure. The number our texts come from is written as the
    // rest of the page writes it.
    const help = byText().getByText(noText());
    expect(help.closest('[role="alert"]')).toBeNull();
    expect(byText().queryByText(new RegExp(`\\${FROM}`))).toBeNull();
    expect(button("Use a different number")).toBeTruthy();
    expect(button("Send a new code")).toBeTruthy();
    // Still nothing to switch on.
    expect(byText().queryAllByRole("checkbox")).toEqual([]);
    // The server's answer was used as it came: nothing was read a second time.
    expect(read).toEqual(["/api/reminders"]);
  });

  it("sends one request when the button is pressed twice before the page has drawn it as busy", async () => {
    await open(NO_NUMBER);
    type(NUMBER_LABEL, TYPED);
    const letGo = holdRequests();
    const form = field(NUMBER_LABEL).form as HTMLFormElement;
    act(() => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    letGo();
    await screen.findByText(`We texted a code to ${SHOWN}.`);
    expect(sent).toHaveLength(1);

    // And the guard lets go afterwards: the next step still goes.
    press("Send a new code");
    await screen.findByText(/We texted a new code/);
    expect(sent).toHaveLength(2);
  });

  it.each([
    ["nothing readable", SAYS.noNumber],
    ["something that is not a Canadian or US number", SAYS.notANumber],
  ])("shows what the server said about %s, at the field, and goes back to it", async (_, said) => {
    await open(NO_NUMBER);
    type(NUMBER_LABEL, "12345");
    server.refuse[GIVE] = said;
    press("Text me a code");

    const problem = await alertSaying(said.message);
    const number = field(NUMBER_LABEL);
    expect(number.getAttribute("aria-invalid")).toBe("true");
    expect(number.getAttribute("aria-describedby")?.split(" ")).toContain(
      problem.closest("[id]")?.id,
    );
    await waitFor(() => expect(document.activeElement).toBe(number));
    expect(number.value).toBe("12345");
    // Nothing was stored, so there is nothing to read again.
    expect(read).toEqual(["/api/reminders"]);

    // Putting it right takes the complaint away, and the button works again.
    server.refuse[GIVE] = undefined;
    type(NUMBER_LABEL, TYPED);
    expect(screen.queryByText(said.message)).toBeNull();
    expect(field(NUMBER_LABEL).getAttribute("aria-invalid")).toBe("false");
    press("Text me a code");
    await screen.findByText(`We texted a code to ${SHOWN}.`);
    expect(sent.map((request) => request.body)).toEqual([{ number: "12345" }, { number: TYPED }]);
  });

  it("shows the code step when the text could not be sent, with what the server said and a way to try again", async () => {
    const said = SAYS.notSent;
    await open(NO_NUMBER);
    setTime(MORNING, "05:55");
    type(NUMBER_LABEL, TYPED);
    server.refuse[GIVE] = said;
    press("Text me a code");

    // The number is stored all the same, so the page reads where things stand.
    const problem = await alertSaying(said.message);
    // The fault was ours. The words do not send the person off to check their number.
    expect(said.message).toContain("on our side, not with your number");
    expect(said.message).not.toMatch(/check/i);
    expect(read).toEqual(["/api/reminders", "/api/reminders"]);
    expect(standing(`${SHOWN} has not been confirmed yet.`)).not.toBeNull();
    expect(screen.queryByText(/We texted a code/)).toBeNull();
    expect(field(CODE_LABEL)).toBeTruthy();
    expect(screen.queryByLabelText(NUMBER_LABEL)).toBeNull();
    await focusOnProblem(problem);
    // What to do when no text arrives is said here as well, as it always is.
    expect(byText().getByText(noText())).toBeTruthy();
    // What was being chosen elsewhere on the page is still there.
    expect(field(`${MORNING} time`).value).toBe("05:55");

    server.refuse[GIVE] = undefined;
    press("Send a new code");
    await screen.findByText(`We texted a new code to ${SHOWN}. Any earlier code no longer works.`);
    expect(screen.queryByText(said.message)).toBeNull();
    expect(sent.map((request) => request.body)).toEqual([{ number: TYPED }, { number: NUMBER }]);
  });

  it("moves to the message only once the page shows where things stand, however long the reading takes", async () => {
    await open(NO_NUMBER);
    type(NUMBER_LABEL, TYPED);
    server.refuse[GIVE] = SAYS.notSent;
    let letGo: () => void = () => undefined;
    server.holdReads = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    press("Text me a code");
    await waitFor(() => expect(read).toHaveLength(2));
    // The page is drawn again meanwhile, for a reason of its own. Focus must not
    // settle anywhere yet: the message is not on the page to move to.
    setTime(MORNING, "05:05");
    expect(screen.queryByText(SAYS.notSent.message)).toBeNull();
    expect(document.activeElement).toBe(document.body);
    letGo();

    const problem = await alertSaying(SAYS.notSent.message);
    await focusOnProblem(problem);
    expect(field(CODE_LABEL)).toBeTruthy();
    expect(field(`${MORNING} time`).value).toBe("05:05");
  });

  it("keeps the message at the number when the text could not be sent and the page could not be read again", async () => {
    await open(NO_NUMBER);
    type(NUMBER_LABEL, TYPED);
    server.refuse[GIVE] = SAYS.notSent;
    server.reads = false;
    press("Text me a code");
    await alertSaying(SAYS.notSent.message);
    expect(field(NUMBER_LABEL).value).toBe(TYPED);
    expect(button("Text me a code").disabled).toBe(false);
  });

  it("says when too many codes have been sent, at the field, and leaves the button to be pressed again", async () => {
    await open(NO_NUMBER);
    type(NUMBER_LABEL, TYPED);
    server.refuse[GIVE] = SAYS.tooMany;
    press("Text me a code");

    const problem = await alertSaying(SAYS.tooMany.message);
    await focusOnProblem(problem);
    expect(field(NUMBER_LABEL).getAttribute("aria-describedby")?.split(" ")).toContain(
      problem.closest("[id]")?.id,
    );
    expect(field(NUMBER_LABEL).value).toBe(TYPED);
    // The number itself may be perfectly good, so the field is not marked as wrong.
    expect(field(NUMBER_LABEL).getAttribute("aria-invalid")).toBe("false");
    // Nothing changed on the server, so nothing is read again.
    expect(read).toEqual(["/api/reminders"]);

    // The page does not decide for the server how long "a while" is. Asked again too
    // soon, the server says the same again; a refused request sends nothing.
    expect(button("Text me a code").disabled).toBe(false);
    press("Text me a code");
    await waitFor(() => expect(sent).toHaveLength(2));
    await alertSaying(SAYS.tooMany.message);
    expect(button("Text me a code").disabled).toBe(false);

    // Later, with the page still open, the same press works.
    server.refuse[GIVE] = undefined;
    pressEnterIn(field(NUMBER_LABEL));
    await screen.findByText(`We texted a code to ${SHOWN}.`);
    expect(screen.queryByText(SAYS.tooMany.message)).toBeNull();
    expect(sent.map((request) => request.body)).toEqual([
      { number: TYPED },
      { number: TYPED },
      { number: TYPED },
    ]);
  });

  it("takes the complaint about too many codes away when another number is typed", async () => {
    await open(NO_NUMBER);
    type(NUMBER_LABEL, TYPED);
    server.refuse[GIVE] = SAYS.tooMany;
    press("Text me a code");
    await alertSaying(SAYS.tooMany.message);

    server.refuse[GIVE] = undefined;
    type(NUMBER_LABEL, "416 555 0199");
    expect(screen.queryByText(SAYS.tooMany.message)).toBeNull();
    press("Text me a code");
    await screen.findByText(`We texted a code to ${OTHER_SHOWN}.`);
    expect(sent).toHaveLength(2);
  });

  it("shows that texts are no longer available when the server says so", async () => {
    await open(NO_NUMBER);
    type(NUMBER_LABEL, TYPED);
    // Text messages were taken out of service while the page sat open.
    server.refuse[GIVE] = SAYS.notAvailable;
    server.reminders = NOT_SET_UP;
    press("Text me a code");

    await waitFor(() => expect(screen.queryByLabelText(NUMBER_LABEL)).toBeNull());
    // Said once, by the page itself, and that is where focus goes.
    const line = standing("Text message reminders are not available yet.");
    await waitFor(() => expect(document.activeElement).toBe(line));
    expect(byText().queryAllByRole("button")).toEqual([]);
    expect(byText().queryByRole("alert")).toBeNull();
  });

  it("shows what the server said when texts are refused but the page still offers them", async () => {
    await open(NO_NUMBER);
    type(NUMBER_LABEL, TYPED);
    server.refuse[GIVE] = SAYS.notAvailable;
    press("Text me a code");
    const problem = await alertSaying(SAYS.notAvailable.message);
    expect(read).toEqual(["/api/reminders", "/api/reminders"]);
    await focusOnProblem(problem);
    expect(field(NUMBER_LABEL).value).toBe(TYPED);
  });

  it("says the server could not be reached, without claiming that nothing happened", async () => {
    await open(NO_NUMBER);
    type(NUMBER_LABEL, TYPED);
    server.refuse[GIVE] = "unreachable";
    press("Text me a code");
    const problem = await alertSaying(UNREACHABLE);
    await focusOnProblem(problem);
    expect(field(NUMBER_LABEL).value).toBe(TYPED);

    server.refuse[GIVE] = undefined;
    press("Text me a code");
    await screen.findByText(`We texted a code to ${SHOWN}.`);
    expect(screen.queryByText(UNREACHABLE)).toBeNull();
  });

  it("shows where things stand when the number was stored and the answer never came", async () => {
    // Texts are on for one number. A new one is given, and the connection drops while
    // the server is waiting on the text: the server has stored the new number, not
    // confirmed, and switched texts off.
    await open(TEXTS_ON);
    setTime(MORNING, "05:35");
    press("Change number");
    type(NEW_NUMBER_LABEL, "416-555-0199");
    server.refuse[GIVE] = "lost";
    press("Text me a code");

    const problem = await alertSaying(UNREACHABLE);
    expect(read).toEqual(["/api/reminders", "/api/reminders"]);
    // Not the old number, shown as if texts were still going to it.
    expect(standing(`${OTHER_SHOWN} has not been confirmed yet.`)).not.toBeNull();
    expect(screen.queryByText(new RegExp(SHOWN))).toBeNull();
    expect(byText().queryAllByRole("checkbox")).toEqual([]);
    // The code may well arrive, and there is somewhere to type it.
    expect(field(CODE_LABEL)).toBeTruthy();
    expect(screen.queryByLabelText(NEW_NUMBER_LABEL)).toBeNull();
    expect(screen.queryByText(/We texted/)).toBeNull();
    await focusOnProblem(problem);
    expect(field(`${MORNING} time`).value).toBe("05:35");

    server.refuse[GIVE] = undefined;
    type(CODE_LABEL, CODE);
    press("Confirm");
    await screen.findByText(/is confirmed/);
    expect(screen.queryByText(UNREACHABLE)).toBeNull();
  });

  it("shows where things stand when the server failed after it had stored the number", async () => {
    await open(CONFIRMED);
    press("Change number");
    type(NEW_NUMBER_LABEL, "416-555-0199");
    server.refuse[GIVE] = SAYS.brokenAfterwards;
    press("Text me a code");

    const problem = await alertSaying(SAYS.brokenAfterwards.message);
    expect(read).toEqual(["/api/reminders", "/api/reminders"]);
    expect(standing(`${OTHER_SHOWN} has not been confirmed yet.`)).not.toBeNull();
    expect(field(CODE_LABEL)).toBeTruthy();
    await focusOnProblem(problem);
  });

  it("reads again after any step that got no answer, and stays as it was when nothing had changed", async () => {
    await open(NO_NUMBER);
    type(NUMBER_LABEL, TYPED);
    server.refuse[GIVE] = "unreachable";
    press("Text me a code");
    await alertSaying(UNREACHABLE);
    expect(read).toEqual(["/api/reminders", "/api/reminders"]);
    expect(field(NUMBER_LABEL).value).toBe(TYPED);

    // The same when the reading fails too: the page is left as it was, with the message.
    server.reads = false;
    press("Text me a code");
    await waitFor(() => expect(read).toHaveLength(3));
    await alertSaying(UNREACHABLE);
    expect(field(NUMBER_LABEL).value).toBe(TYPED);
    expect(button("Text me a code").disabled).toBe(false);
  });

  it("offers the way back in to someone who has been signed out, and shows any other answer as it came", async () => {
    await open(NO_NUMBER);
    type(NUMBER_LABEL, TYPED);
    server.refuse[GIVE] = SAYS.signedOut;
    press("Text me a code");
    await screen.findByText(/You have been signed out, so this was not saved/);
    expect(screen.getByRole("link", { name: "Sign in again" })).toBeTruthy();

    server.refuse[GIVE] = SAYS.broken;
    press("Text me a code");
    await alertSaying(SAYS.broken.message);
    expect(screen.queryByText(/You have been signed out/)).toBeNull();
    expect(field(NUMBER_LABEL).value).toBe(TYPED);
  });
});

describe("confirming a number", () => {
  it("shows the number back, asks for the code, and says how long a code works", async () => {
    await open(UNCONFIRMED);
    expect(standing(`${SHOWN} has not been confirmed yet.`)).not.toBeNull();
    const code = field(CODE_LABEL);
    expect(code.getAttribute("inputmode")).toBe("numeric");
    expect(code.getAttribute("autocomplete")).toBe("one-time-code");
    expect(PHONE_CODE_MINUTES).toBe(10);
    const hint = screen.getByText(
      "Enter the 6 digits from the text. A code works for 10 minutes. After that, ask for a new one.",
    );
    expect(code.getAttribute("aria-describedby")).toBe(hint.id);
    expect(
      byText()
        .getAllByRole("button")
        .map((each) => each.textContent),
    ).toEqual(["Confirm", "Send a new code", "Use a different number", "Remove this number"]);
    // Not confirmed, so nothing to switch on.
    expect(byText().queryAllByRole("checkbox")).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("sends the code, says the number is confirmed and moves there, and only then offers the switch", async () => {
    await open(UNCONFIRMED);
    type(CODE_LABEL, CODE);
    const letGo = holdRequests();
    press("Confirm");
    expect(
      ((await screen.findByRole("button", { name: "Confirming…" })) as HTMLButtonElement).disabled,
    ).toBe(true);
    letGo();

    const words = `${SHOWN} is confirmed. To get reminders by text, switch them on below, then save.`;
    await screen.findByText(words);
    expect(document.activeElement).toBe(standing(words));
    expect(sent).toEqual([
      { method: "POST", path: "/api/reminders/phone/confirm", body: { code: CODE } },
    ]);
    expect(read).toEqual(["/api/reminders"]);
    expect(screen.queryByLabelText(CODE_LABEL)).toBeNull();
    expect(
      byText()
        .getAllByRole("button")
        .map((each) => each.textContent),
    ).toEqual(["Change number", "Remove this number"]);
    // Confirming a number switches nothing on.
    expect(field(TEXT_ME).checked).toBe(false);
    expect(field(TEXT_ME).disabled).toBe(false);
    expect(screen.queryByLabelText(AGREE)).toBeNull();

    // Once texts are on, the line stops saying to switch them on.
    fireEvent.click(field(TEXT_ME));
    fireEvent.click(field(AGREE));
    save();
    await screen.findByText("Saved.");
    expect(standing(`${SHOWN} is confirmed.`)).not.toBeNull();
    expect(screen.queryByText(/switch them on below/)).toBeNull();
  });

  it("sends one request when Confirm is pressed twice before the page has drawn it as busy", async () => {
    await open(UNCONFIRMED);
    type(CODE_LABEL, CODE);
    const letGo = holdRequests();
    const form = field(CODE_LABEL).form as HTMLFormElement;
    act(() => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    letGo();
    await screen.findByText(/is confirmed/);
    expect(sent).toHaveLength(1);
  });

  it.each([
    ["no code", SAYS.noCode],
    ["a code that is not 6 digits", SAYS.notSixDigits],
    ["the wrong code", SAYS.wrongCode],
  ])("shows what the server said about %s, at the field, and goes back to it", async (_, said) => {
    await open(UNCONFIRMED);
    type(CODE_LABEL, "111111");
    server.refuse[CONFIRM] = said;
    press("Confirm");

    const problem = await alertSaying(said.message);
    const code = field(CODE_LABEL);
    expect(code.getAttribute("aria-invalid")).toBe("true");
    expect(code.getAttribute("aria-describedby")?.split(" ")).toContain(
      problem.closest("[id]")?.id,
    );
    await waitFor(() => expect(document.activeElement).toBe(code));
    expect(code.value).toBe("111111");
    expect(read).toEqual(["/api/reminders"]);
    expect(byText().queryAllByRole("checkbox")).toEqual([]);

    server.refuse[CONFIRM] = undefined;
    type(CODE_LABEL, CODE);
    expect(screen.queryByText(said.message)).toBeNull();
    expect(field(CODE_LABEL).getAttribute("aria-invalid")).toBe("false");
    press("Confirm");
    await screen.findByText(/is confirmed/);
    expect(sent.map((request) => request.body)).toEqual([{ code: "111111" }, { code: CODE }]);
  });

  it.each([
    ["has been tried too many times", SAYS.tooManyTries],
    ["no longer works", SAYS.codeExpired],
  ])("says when the code %s, and a new one can be asked for", async (_, said) => {
    await open(UNCONFIRMED);
    type(CODE_LABEL, CODE);
    server.refuse[CONFIRM] = said;
    press("Confirm");

    const problem = await alertSaying(said.message);
    await focusOnProblem(problem);
    // The server held something the page did not know, so the page reads it again.
    expect(read).toEqual(["/api/reminders", "/api/reminders"]);
    expect(byText().queryAllByRole("checkbox")).toEqual([]);

    press("Send a new code");
    await screen.findByText(`We texted a new code to ${SHOWN}. Any earlier code no longer works.`);
    expect(screen.queryByText(said.message)).toBeNull();
    expect(sent[1]).toEqual({
      method: "PUT",
      path: "/api/reminders/phone",
      body: { number: NUMBER },
    });
  });

  it("shows where things really stand when the number was confirmed somewhere else meanwhile", async () => {
    await open(UNCONFIRMED);
    type(CODE_LABEL, CODE);
    // Confirmed in another window: there is no code left to check against.
    server.reminders = CONFIRMED;
    server.refuse[CONFIRM] = SAYS.codeExpired;
    press("Confirm");
    // The code field has gone, and the message is still said.
    const problem = await alertSaying(SAYS.codeExpired.message);
    await waitFor(() => expect(screen.queryByLabelText(CODE_LABEL)).toBeNull());
    await focusOnProblem(problem);
    expect(field(TEXT_ME)).toBeTruthy();
  });

  it("says the server could not be reached, or that the person is signed out, and keeps the code", async () => {
    await open(UNCONFIRMED);
    type(CODE_LABEL, CODE);
    server.refuse[CONFIRM] = "unreachable";
    press("Confirm");
    await alertSaying(UNREACHABLE);
    expect(field(CODE_LABEL).value).toBe(CODE);

    server.refuse[CONFIRM] = SAYS.signedOut;
    press("Confirm");
    await screen.findByText(/You have been signed out/);
    expect(screen.queryByText(UNREACHABLE)).toBeNull();
    expect(field(CODE_LABEL).value).toBe(CODE);
  });
});

describe("asking for a new code", () => {
  it("sends the same number again, says a new code was texted and moves there", async () => {
    await open(UNCONFIRMED);
    type(CODE_LABEL, "12");
    const letGo = holdRequests();
    press("Send a new code");
    expect(
      ((await screen.findByRole("button", { name: "Sending…" })) as HTMLButtonElement).disabled,
    ).toBe(true);
    // The other steps wait their turn.
    expect(button("Confirm").disabled).toBe(true);
    letGo();

    const words = `We texted a new code to ${SHOWN}. Any earlier code no longer works.`;
    await screen.findByText(words);
    expect(document.activeElement).toBe(standing(words));
    expect(sent).toEqual([
      { method: "PUT", path: "/api/reminders/phone", body: { number: NUMBER } },
    ]);
    // Half a code for the old text is no use for the new one.
    expect(field(CODE_LABEL).value).toBe("");
  });

  it("stops saying a code was texted when asking for a new one got no answer", async () => {
    await open(NO_NUMBER);
    type(NUMBER_LABEL, TYPED);
    press("Text me a code");
    await screen.findByText(`We texted a code to ${SHOWN}.`);

    // The server may have made a new code before the connection dropped, and then the
    // one in the first text has stopped working. The page cannot tell.
    server.refuse[GIVE] = "lost";
    press("Send a new code");
    await alertSaying(UNREACHABLE);
    expect(screen.queryByText(/We texted/)).toBeNull();
    expect(standing(`${SHOWN} has not been confirmed yet.`)).not.toBeNull();
  });

  it("stops saying a code was texted when the server failed while making a new one", async () => {
    await open(NO_NUMBER);
    type(NUMBER_LABEL, TYPED);
    press("Text me a code");
    await screen.findByText(`We texted a code to ${SHOWN}.`);

    server.refuse[GIVE] = SAYS.brokenAfterwards;
    press("Send a new code");
    await alertSaying(SAYS.brokenAfterwards.message);
    expect(screen.queryByText(/We texted/)).toBeNull();
    expect(standing(`${SHOWN} has not been confirmed yet.`)).not.toBeNull();
  });

  it("sends one request when the button is pressed twice in one go", async () => {
    await open(UNCONFIRMED);
    const letGo = holdRequests();
    const again = button("Send a new code");
    act(() => {
      fireEvent.click(again);
      fireEvent.click(again);
    });
    letGo();
    await screen.findByText(/We texted a new code/);
    expect(sent).toHaveLength(1);
  });

  it("says when too many codes have been sent, keeps the button, and still takes a code", async () => {
    await open(UNCONFIRMED);
    server.refuse[GIVE] = SAYS.tooMany;
    press("Send a new code");

    const problem = await alertSaying(SAYS.tooMany.message);
    await focusOnProblem(problem);
    expect(read).toEqual(["/api/reminders"]);
    // Still there to be pressed: the code in hand stops working after ten minutes, and
    // without the button there would then be no way on short of loading the page again.
    expect(button("Send a new code").disabled).toBe(false);
    expect(screen.queryByRole("button", { name: "Sending…" })).toBeNull();
    expect(button("Use a different number").disabled).toBe(false);

    // A code from an earlier text still works: being refused a new one changed nothing.
    type(CODE_LABEL, "111111");
    server.refuse[CONFIRM] = SAYS.wrongCode;
    press("Confirm");
    await screen.findByText(SAYS.wrongCode.message);
    expect(button("Send a new code").disabled).toBe(false);
    server.refuse[CONFIRM] = undefined;
    type(CODE_LABEL, CODE);
    press("Confirm");
    await screen.findByText(/is confirmed/);
    expect(sent.map((request) => request.path)).toEqual([
      "/api/reminders/phone",
      "/api/reminders/phone/confirm",
      "/api/reminders/phone/confirm",
    ]);
  });

  it("sends a new code when the button is pressed again after the wait, on the same page", async () => {
    await open(UNCONFIRMED);
    server.refuse[GIVE] = SAYS.tooMany;
    press("Send a new code");
    await alertSaying(SAYS.tooMany.message);
    // Meanwhile the code in hand runs out.
    type(CODE_LABEL, CODE);
    server.refuse[CONFIRM] = SAYS.codeExpired;
    press("Confirm");
    await alertSaying(SAYS.codeExpired.message);
    expect(screen.queryByText(SAYS.tooMany.message)).toBeNull();

    // The hour is up. Nothing was loaded again, and the button is where it was.
    server.refuse[GIVE] = undefined;
    server.refuse[CONFIRM] = undefined;
    press("Send a new code");
    await screen.findByText(`We texted a new code to ${SHOWN}. Any earlier code no longer works.`);
    expect(screen.queryByRole("alert")).toBeNull();
    type(CODE_LABEL, CODE);
    press("Confirm");
    await screen.findByText(/is confirmed/);
  });

  it("says when the new text could not be sent, and can be asked again", async () => {
    await open(UNCONFIRMED);
    press("Send a new code");
    await screen.findByText(/We texted a new code/);

    server.refuse[GIVE] = SAYS.notSent;
    press("Send a new code");
    const problem = await alertSaying(SAYS.notSent.message);
    await focusOnProblem(problem);
    // The code from the earlier text stopped working when the new one was asked for,
    // so the page no longer says a code was texted.
    expect(screen.queryByText(/We texted/)).toBeNull();
    expect(standing(`${SHOWN} has not been confirmed yet.`)).not.toBeNull();
    expect(button("Send a new code").disabled).toBe(false);

    server.refuse[GIVE] = "unreachable";
    press("Send a new code");
    await alertSaying(UNREACHABLE);
    expect(screen.queryByText(SAYS.notSent.message)).toBeNull();
  });
});

describe("using a different number", () => {
  it("opens a field for the new number, moves to it, and can be called off", async () => {
    await open(UNCONFIRMED);
    press("Use a different number");
    const number = field(NEW_NUMBER_LABEL);
    expect(document.activeElement).toBe(number);
    expect(number.type).toBe("tel");
    // What pressing the button will do to the number they have now.
    expect(screen.getByText(`${HINT} Pressing the button replaces ${SHOWN} at once.`)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Use a different number" })).toBeNull();

    type(NEW_NUMBER_LABEL, "416");
    press("Cancel");
    expect(screen.queryByLabelText(NEW_NUMBER_LABEL)).toBeNull();
    expect(document.activeElement).toBe(button("Use a different number"));
    expect(sent).toEqual([]);
  });

  it("replaces the number, asks for the new one's code, and takes the switch away until it is confirmed", async () => {
    await open(TEXTS_ON);
    expect(field(TEXT_ME).checked).toBe(true);
    press("Change number");
    // Texts are on, so the person is told they will go off.
    expect(
      screen.getByText(
        `${HINT} Pressing the button replaces ${SHOWN} at once. Text message reminders are switched off until you confirm the new number and switch them on again.`,
      ),
    ).toBeTruthy();
    type(NEW_NUMBER_LABEL, "416-555-0199");
    press("Text me a code");

    const words = `We texted a code to ${OTHER_SHOWN}.`;
    await screen.findByText(words);
    expect(document.activeElement).toBe(standing(words));
    expect(sent).toEqual([
      { method: "PUT", path: "/api/reminders/phone", body: { number: "416-555-0199" } },
    ]);
    expect(screen.queryByLabelText(NEW_NUMBER_LABEL)).toBeNull();
    expect(byText().queryAllByRole("checkbox")).toEqual([]);

    // Once confirmed, texts are off and switching them on is agreeing afresh.
    type(CODE_LABEL, CODE);
    press("Confirm");
    await screen.findByText(/is confirmed/);
    const texting = field(`Text me at ${OTHER_SHOWN}`);
    expect(texting.checked).toBe(false);
    save();
    await screen.findByText("Saved.");
    expect(textsIn(sent[2])).toEqual({ on: false });
  });

  it("keeps the field open, with the message, when the new number is not one", async () => {
    await open(CONFIRMED);
    press("Change number");
    type(NEW_NUMBER_LABEL, "0000");
    server.refuse[GIVE] = SAYS.notANumber;
    pressEnterIn(field(NEW_NUMBER_LABEL));
    await alertSaying(SAYS.notANumber.message);
    await waitFor(() => expect(document.activeElement).toBe(field(NEW_NUMBER_LABEL)));
    // The number they had is untouched.
    expect(standing(`Your mobile number is ${SHOWN}.`)).not.toBeNull();
    expect(field(TEXT_ME)).toBeTruthy();

    // Calling it off takes the complaint with it.
    press("Cancel");
    expect(screen.queryByText(SAYS.notANumber.message)).toBeNull();
  });

  it("does not say a code was texted to a new number when it was the old one that got it", async () => {
    await open(NO_NUMBER);
    type(NUMBER_LABEL, TYPED);
    press("Text me a code");
    await screen.findByText(`We texted a code to ${SHOWN}.`);

    press("Use a different number");
    type(NEW_NUMBER_LABEL, "416-555-0199");
    server.refuse[GIVE] = SAYS.notSent;
    press("Text me a code");
    await alertSaying(SAYS.notSent.message);
    await screen.findByText(`${OTHER_SHOWN} has not been confirmed yet.`);
    expect(screen.queryByText(/We texted/)).toBeNull();
  });

  it("does not say a code was texted to a number that was given somewhere else", async () => {
    await open(NO_NUMBER);
    type(NUMBER_LABEL, TYPED);
    press("Text me a code");
    await screen.findByText(`We texted a code to ${SHOWN}.`);

    // Another number is given in another window. This page learns of it when the code
    // for the first one is refused and it reads where things stand.
    server.reminders = loaded(texts("unconfirmed", "+14165550199"));
    server.refuse[CONFIRM] = SAYS.codeExpired;
    type(CODE_LABEL, CODE);
    press("Confirm");
    await screen.findByText(`${OTHER_SHOWN} has not been confirmed yet.`);
    expect(screen.queryByText(/We texted/)).toBeNull();
  });

  it("shows the code step for the new number when its text could not be sent", async () => {
    await open(CONFIRMED);
    press("Change number");
    type(NEW_NUMBER_LABEL, "416-555-0199");
    server.refuse[GIVE] = SAYS.notSent;
    press("Text me a code");
    await alertSaying(SAYS.notSent.message);
    expect(standing(`${OTHER_SHOWN} has not been confirmed yet.`)).not.toBeNull();
    expect(screen.queryByLabelText(NEW_NUMBER_LABEL)).toBeNull();
    expect(button("Send a new code")).toBeTruthy();
    expect(byText().queryAllByRole("checkbox")).toEqual([]);
  });
});

describe("removing a number", () => {
  it("asks first, on the page, and can be called off", async () => {
    const asked = vi.spyOn(window, "confirm");
    await open(UNCONFIRMED);
    press("Remove this number");
    const question = screen.getByText(`Remove ${SHOWN}?`);
    expect(document.activeElement).toBe(question);
    // Texts are not on, so there is nothing more to warn of.
    expect(screen.queryByText(/will be switched off/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove this number" })).toBeNull();

    press("Cancel");
    expect(screen.queryByText(`Remove ${SHOWN}?`)).toBeNull();
    expect(document.activeElement).toBe(button("Remove this number"));
    expect(sent).toEqual([]);
    expect(asked).not.toHaveBeenCalled();
  });

  it("removes it, says so and moves there, and asks for a number again", async () => {
    const asked = vi.spyOn(window, "confirm");
    await open(UNCONFIRMED);
    press("Remove this number");
    const letGo = holdRequests();
    press("Remove");
    expect(
      ((await screen.findByRole("button", { name: "Removing…" })) as HTMLButtonElement).disabled,
    ).toBe(true);
    letGo();

    const words = "Your number has been removed. Text message reminders are off.";
    await screen.findByText(words);
    expect(document.activeElement).toBe(standing(words));
    expect(sent).toEqual([{ method: "DELETE", path: "/api/reminders/phone", body: null }]);
    expect(read).toEqual(["/api/reminders"]);
    expect(field(NUMBER_LABEL).value).toBe("");
    expect(screen.queryByLabelText(CODE_LABEL)).toBeNull();
    expect(screen.queryByText(new RegExp(SHOWN))).toBeNull();
    expect(asked).not.toHaveBeenCalled();
  });

  it("says, before it is confirmed, that texts which are on will be switched off", async () => {
    await open(TEXTS_ON);
    press("Remove this number");
    expect(
      screen.getByText(`Remove ${SHOWN}? Text message reminders will be switched off.`),
    ).toBeTruthy();
    expect(sent).toEqual([]);

    press("Remove");
    await screen.findByText("Your number has been removed. Text message reminders are off.");
    expect(byText().queryAllByRole("checkbox")).toEqual([]);
    // And the next save says texts are off, as the server already holds.
    save();
    await screen.findByText("Saved.");
    expect(textsIn(sent[1])).toEqual({ on: false });
  });

  it("sends one request when Remove is pressed twice in one go", async () => {
    await open(CONFIRMED);
    press("Remove this number");
    const letGo = holdRequests();
    const remove = button("Remove");
    act(() => {
      fireEvent.click(remove);
      fireEvent.click(remove);
    });
    letGo();
    await screen.findByText(/has been removed/);
    expect(sent).toHaveLength(1);
  });

  it("shows the number as gone when it was removed and the answer never came", async () => {
    await open(TEXTS_ON);
    press("Remove this number");
    server.refuse[REMOVE] = "lost";
    press("Remove");
    const problem = await alertSaying(UNREACHABLE);
    expect(read).toEqual(["/api/reminders", "/api/reminders"]);
    await focusOnProblem(problem);
    expect(screen.queryByText(new RegExp(SHOWN))).toBeNull();
    expect(field(NUMBER_LABEL).value).toBe("");
    expect(byText().queryAllByRole("checkbox")).toEqual([]);
  });

  it("shows the number as confirmed when its code was taken and the answer never came", async () => {
    await open(UNCONFIRMED);
    type(CODE_LABEL, CODE);
    server.refuse[CONFIRM] = "lost";
    press("Confirm");
    await alertSaying(UNREACHABLE);
    expect(read).toEqual(["/api/reminders", "/api/reminders"]);
    expect(standing(`Your mobile number is ${SHOWN}.`)).not.toBeNull();
    expect(screen.queryByLabelText(CODE_LABEL)).toBeNull();
    expect(field(TEXT_ME).checked).toBe(false);
  });

  it("says when it did not work, beside the question, and can be tried again", async () => {
    await open(CONFIRMED);
    press("Remove this number");
    server.refuse[REMOVE] = "unreachable";
    press("Remove");
    const problem = await alertSaying(UNREACHABLE);
    await focusOnProblem(problem);
    expect(screen.getByText(`Remove ${SHOWN}?`)).toBeTruthy();
    expect(standing(`Your mobile number is ${SHOWN}.`)).not.toBeNull();

    server.refuse[REMOVE] = SAYS.broken;
    press("Remove");
    await alertSaying(SAYS.broken.message);
    expect(screen.queryByText(UNREACHABLE)).toBeNull();

    server.refuse[REMOVE] = undefined;
    press("Remove");
    await screen.findByText(/has been removed/);
    expect(screen.queryByText(SAYS.broken.message)).toBeNull();
    expect(sent).toHaveLength(3);
  });
});

describe("switching text messages on", () => {
  it("shows what is being agreed to, and is not saved until the box is ticked", async () => {
    await open(CONFIRMED);
    expect(standing(`Your mobile number is ${SHOWN}.`)).not.toBeNull();
    const texting = field(TEXT_ME);
    expect(texting.checked).toBe(false);
    expect(screen.queryByLabelText(AGREE)).toBeNull();

    fireEvent.click(texting);
    const wording = smsAgreement(SHOWN, FROM_SHOWN, POSTAL_ADDRESS);
    expect(wording).toHaveLength(6);
    for (const paragraph of wording) expect(byText().getByText(paragraph)).toBeTruthy();
    expect(wording.join(" ")).toContain("Message and data rates may apply.");
    expect(field(AGREE).checked).toBe(false);

    save();
    expect(screen.getByRole("alert").textContent).toBe(
      "Tick the box to agree to get these texts, or switch text messages off. Nothing has been saved.",
    );
    expect(screen.queryByText("Saved.")).toBeNull();
    // Refused in the page: the server was not asked.
    expect(sent).toEqual([]);
    expect(field(TEXT_ME).checked).toBe(true);

    fireEvent.click(field(AGREE));
    expect(screen.queryByRole("alert")).toBeNull();
    save();
    await screen.findByText("Saved.");
    expect(sent).toEqual([
      {
        method: "PUT",
        path: "/api/reminders",
        body: {
          timeZone: TORONTO,
          morning: { on: true, at: "07:30" },
          evening: { on: false, at: "21:00" },
          email: { on: false },
          sms: { on: true, agreedTo: SMS_AGREEMENT_VERSION, number: NUMBER },
        },
      },
    ]);
  });

  it("sends the agreement once, at the moment of switching on, and says where texts stand with every save", async () => {
    await open(CONFIRMED);
    // Before anything is switched on.
    save();
    await screen.findByText("Saved.");

    fireEvent.click(field(TEXT_ME));
    fireEvent.click(field(AGREE));
    save();
    await waitFor(() => expect(saves()).toHaveLength(2));
    await screen.findByText("Saved.");
    // On now, as far as the server is concerned: nothing more to agree to.
    expect(field(TEXT_ME).checked).toBe(true);
    expect(screen.queryByLabelText(AGREE)).toBeNull();
    expect(
      screen.queryByText(smsAgreement(SHOWN, FROM_SHOWN, POSTAL_ADDRESS)[0] as string),
    ).toBeNull();

    setTime(MORNING, "06:30");
    save();
    await waitFor(() => expect(saves()).toHaveLength(3));
    await screen.findByText("Saved.");

    fireEvent.click(field(TEXT_ME));
    save();
    await waitFor(() => expect(saves()).toHaveLength(4));
    expect(sent.map(textsIn)).toEqual([
      { on: false },
      { on: true, agreedTo: SMS_AGREEMENT_VERSION, number: NUMBER },
      { on: true },
      { on: false },
    ]);
  });

  it("says texts are off with a save made before any number is given, or before it is confirmed", async () => {
    await open(NO_NUMBER);
    save();
    await screen.findByText("Saved.");
    cleanup();
    await open(UNCONFIRMED);
    save();
    await screen.findByText("Saved.");
    expect(sent.map(textsIn)).toEqual([{ on: false }, { on: false }]);
  });

  it("asks afresh when it is switched off and on again, and a tick does not outlast the switch", async () => {
    await open(TEXTS_ON);
    expect(screen.queryByLabelText(AGREE)).toBeNull();
    fireEvent.click(field(TEXT_ME));
    // Off and on again before saving is no change, so there is nothing to agree to.
    fireEvent.click(field(TEXT_ME));
    expect(screen.queryByLabelText(AGREE)).toBeNull();
    fireEvent.click(field(TEXT_ME));
    save();
    await screen.findByText("Saved.");
    expect(textsIn(sent[0])).toEqual({ on: false });

    fireEvent.click(field(TEXT_ME));
    fireEvent.click(field(AGREE));
    fireEvent.click(field(TEXT_ME));
    fireEvent.click(field(TEXT_ME));
    expect(field(AGREE).checked).toBe(false);
    save();
    expect(screen.getByRole("alert").textContent).toMatch(
      /^Tick the box to agree to get these texts/,
    );
    expect(sent).toHaveLength(1);
  });

  it("asks for each agreement by itself when email and texts are switched on together", async () => {
    await open(CONFIRMED);
    fireEvent.click(field(EMAIL_ME));
    fireEvent.click(field(TEXT_ME));
    fireEvent.click(field(AGREE));
    save();
    expect(screen.getByRole("alert").textContent).toMatch(
      /^Tick the box to agree to get these emails/,
    );
    fireEvent.click(field(AGREE_TO_EMAIL));
    fireEvent.click(field(AGREE));
    save();
    expect(screen.getByRole("alert").textContent).toMatch(
      /^Tick the box to agree to get these texts/,
    );
    expect(sent).toEqual([]);

    fireEvent.click(field(AGREE));
    save();
    await screen.findByText("Saved.");
    expect(sent[0]?.body).toMatchObject({
      email: { on: true, agreedTo: EMAIL_AGREEMENT_VERSION },
      sms: { on: true, agreedTo: SMS_AGREEMENT_VERSION, number: NUMBER },
    });
  });

  it("says what will and will not be sent, now that there are two ways to send", async () => {
    await open(CONFIRMED);
    // A reminder is on, and neither way of sending it is.
    expect(
      screen.getByText(
        "A reminder is switched on, but nothing will be sent until email or text messages are switched on too.",
      ),
    ).toBeTruthy();
    fireEvent.click(field(TEXT_ME));
    expect(screen.queryByText(/nothing will be sent/)).toBeNull();

    fireEvent.click(field(MORNING));
    expect(
      screen.getByText(
        "Text messages are switched on, but no reminder is, so nothing will be sent.",
      ),
    ).toBeTruthy();
    fireEvent.click(field(EMAIL_ME));
    expect(
      screen.getByText(
        "Email and text messages are switched on, but no reminder is, so nothing will be sent.",
      ),
    ).toBeTruthy();
    fireEvent.click(field(TEXT_ME));
    expect(
      screen.getByText("Email is switched on, but no reminder is, so nothing will be sent."),
    ).toBeTruthy();
  });
});

describe("text messages that were switched off from outside the page", () => {
  it("by a reply of STOP: the page says to text START first, and switching back on is agreeing again", async () => {
    await open(loaded(texts("ready", NUMBER), { sms: { on: false, stopped: "reply" } }));
    const said = byText().getByRole("note");
    expect(said.textContent).toBe(
      `Text message reminders were switched off because ${SHOWN} replied STOP, and our texts to that phone are now blocked. To get them again, first text START to ${FROM_SHOWN} from that phone. Then switch them back on here.`,
    );
    expect(field(TEXT_ME).checked).toBe(false);
    expect(field(TEXT_ME).disabled).toBe(false);

    // Saving something else does not take the notice away: there is still START to send.
    setTime(MORNING, "06:05");
    save();
    await screen.findByText("Saved.");
    expect(textsIn(sent[0])).toEqual({ on: false });
    expect(byText().getByRole("note")).toBeTruthy();

    fireEvent.click(field(TEXT_ME));
    expect(field(AGREE).checked).toBe(false);
    save();
    expect(screen.getByRole("alert").textContent).toMatch(/^Tick the box/);
    fireEvent.click(field(AGREE));
    save();
    await waitFor(() => expect(saves()).toHaveLength(2));
    expect(textsIn(sent[1])).toEqual({ on: true, agreedTo: SMS_AGREEMENT_VERSION, number: NUMBER });
    await waitFor(() => expect(byText().queryByRole("note")).toBeNull());
  });

  it("by a reply of STOP from a number not yet confirmed: the page says to confirm it as well", async () => {
    await open(loaded(texts("unconfirmed", NUMBER), { sms: { on: false, stopped: "reply" } }));
    expect(byText().getByRole("note").textContent).toBe(
      `Text message reminders were switched off because ${SHOWN} replied STOP, and our texts to that phone are now blocked. To get them again, first text START to ${FROM_SHOWN} from that phone. Then confirm the number and switch them back on here.`,
    );
  });

  it("by us, because texts could not be delivered: the page says to check the number or give another", async () => {
    await open(loaded(texts("ready", NUMBER), { sms: { on: false, stopped: "undeliverable" } }));
    expect(byText().getByRole("note").textContent).toBe(
      `We could not deliver texts to ${SHOWN}, so text message reminders were switched off. Check that the number is right, or give a different one.`,
    );
    expect(button("Change number")).toBeTruthy();
    expect(field(TEXT_ME).checked).toBe(false);
  });

  it("says nothing of the kind when nothing of the kind happened", async () => {
    await open(CONFIRMED);
    expect(byText().queryByRole("note")).toBeNull();
    expect(screen.queryByText(/were switched off/)).toBeNull();
  });
});

describe("a save the server refuses because of text messages", () => {
  it("reads the settings again when texts were stopped meanwhile, and says why under their heading", async () => {
    await open(CONFIRMED);
    fireEvent.click(field(TEXT_ME));
    fireEvent.click(field(AGREE));
    save();
    await screen.findByText("Saved.");
    sent.length = 0;
    // The phone replies STOP while this page sits open.
    server.reminders = loaded(texts("ready", NUMBER), { sms: { on: false, stopped: "reply" } });
    server.refuse[SAVE] = SAYS.agreeToTexts;
    setTime(MORNING, "06:50");
    save();

    const why = await byText().findByText(SAYS.agreeToTexts.message);
    expect(why.closest('[role="alert"]')).not.toBeNull();
    expect(textsIn(sent[0])).toEqual({ on: true });
    // By the Save button, for someone looking there, without saying it aloud twice.
    const pointer = screen.getByText(
      'Nothing was saved. The reason is under "By text message", above.',
    );
    expect(pointer.closest('[role="alert"]')).toBeNull();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(under("By email").queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/The wording for/)).toBeNull();

    // The page now shows what happened and asks for what is needed. The time typed is kept.
    await byText().findByRole("note");
    expect(field(AGREE).checked).toBe(false);
    expect(field(`${MORNING} time`).value).toBe("06:50");

    server.refuse[SAVE] = undefined;
    fireEvent.click(field(AGREE));
    save();
    await screen.findByText("Saved.");
    expect(sent[1]?.body).toEqual({
      timeZone: TORONTO,
      morning: { on: true, at: "06:50" },
      evening: { on: false, at: "21:00" },
      email: { on: false },
      sms: { on: true, agreedTo: SMS_AGREEMENT_VERSION, number: NUMBER },
    });
    expect(screen.queryByText(SAYS.agreeToTexts.message)).toBeNull();
    expect(screen.queryByText(/Nothing was saved/)).toBeNull();
  });

  it("asks for a reload, and takes the tick back, when the text message wording has changed", async () => {
    await open(CONFIRMED);
    fireEvent.click(field(TEXT_ME));
    fireEvent.click(field(AGREE));
    server.refuse[SAVE] = SAYS.agreeToTexts;
    save();

    const alert = await screen.findByText(/The wording for text message reminders has changed/);
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toBe(
      "The wording for text message reminders has changed, so nothing was saved. Reload to read it. Reload",
    );
    expect(button("Reload")).toBeTruthy();
    // The old wording is no longer shown as agreed to, and the server's own message,
    // which would send the person round in a circle, is not shown.
    expect(field(AGREE).checked).toBe(false);
    expect(screen.queryByText(SAYS.agreeToTexts.message)).toBeNull();
    expect(screen.queryByText(/Nothing was saved\. The reason/)).toBeNull();
    expect(textsIn(sent[0])).toEqual({ on: true, agreedTo: SMS_AGREEMENT_VERSION, number: NUMBER });
    // Reading the settings again would not bring new wording.
    expect(read).toEqual(["/api/reminders"]);

    // Saved without texts, the complaint has had its say.
    server.refuse[SAVE] = undefined;
    fireEvent.click(field(TEXT_ME));
    save();
    await screen.findByText("Saved.");
    expect(screen.queryByText(/The wording for/)).toBeNull();
    expect(textsIn(sent[1])).toEqual({ on: false });
  });

  it("asks again, for the number that is confirmed now, when the number was changed somewhere else", async () => {
    const OTHER = "+14165550199";
    await open(CONFIRMED);
    setTime(MORNING, "06:20");
    fireEvent.click(field(TEXT_ME));
    // The wording read and agreed to names this number.
    expect(
      byText().getByText(smsAgreement(SHOWN, FROM_SHOWN, POSTAL_ADDRESS)[0] as string),
    ).toBeTruthy();
    fireEvent.click(field(AGREE));

    // On another device the number is replaced and the new one confirmed.
    server.reminders = loaded(texts("ready", OTHER));
    server.refuse[SAVE] = SAYS.numberChanged;
    save();

    // The server is told which number the wording named, and refuses.
    const why = await byText().findByText(SAYS.numberChanged.message);
    expect(why.closest('[role="alert"]')).not.toBeNull();
    expect(textsIn(sent[0])).toEqual({
      on: true,
      agreedTo: SMS_AGREEMENT_VERSION,
      number: NUMBER,
    });
    expect(
      screen.getByText('Nothing was saved. The reason is under "By text message", above.'),
    ).toBeTruthy();
    // Not a matter of new wording: a reload is not what is needed.
    expect(screen.queryByText(/The wording for/)).toBeNull();

    // The page has read where things stand: the new number, its wording, and no tick.
    const texting = await screen.findByLabelText(`Text me at ${OTHER_SHOWN}`);
    expect((texting as HTMLInputElement).checked).toBe(true);
    expect(
      byText().getByText(smsAgreement(OTHER_SHOWN, FROM_SHOWN, POSTAL_ADDRESS)[0] as string),
    ).toBeTruthy();
    expect(screen.queryByText(new RegExp(SHOWN))).toBeNull();
    expect(field(AGREE).checked).toBe(false);
    expect(field(`${MORNING} time`).value).toBe("06:20");

    // Saving without the tick is still refused in the page.
    server.refuse[SAVE] = undefined;
    save();
    expect(screen.getByText(/^Tick the box to agree to get these texts/)).toBeTruthy();
    expect(saves()).toHaveLength(1);

    fireEvent.click(field(AGREE));
    save();
    await screen.findByText("Saved.");
    expect(textsIn(sent[1])).toEqual({ on: true, agreedTo: SMS_AGREEMENT_VERSION, number: OTHER });
    expect(screen.queryByText(SAYS.numberChanged.message)).toBeNull();
  });

  it("takes the tick back when the page learns, any other way, that the number is another one", async () => {
    await open(CONFIRMED);
    fireEvent.click(field(EMAIL_ME));
    fireEvent.click(field(TEXT_ME));
    fireEvent.click(field(AGREE));
    // The number is replaced elsewhere. This save is refused about email, and the page
    // reads everything again.
    server.reminders = loaded(texts("ready", "+14165550199"));
    server.refuse[SAVE] = SAYS.emailNotAvailable;
    fireEvent.click(field(AGREE_TO_EMAIL));
    save();
    await under("By email").findByText(SAYS.emailNotAvailable.message);

    // The tick was for wording that named the old number. It does not carry over.
    await screen.findByLabelText(`Text me at ${OTHER_SHOWN}`);
    expect(field(AGREE).checked).toBe(false);
    expect(field(AGREE_TO_EMAIL).checked).toBe(true);
  });

  it("goes by the code of the refusal, never its words, to tell email from text messages", async () => {
    await open(CONFIRMED);
    fireEvent.click(field(EMAIL_ME));
    fireEvent.click(field(AGREE_TO_EMAIL));
    fireEvent.click(field(TEXT_ME));
    fireEvent.click(field(AGREE));
    // Words that would mislead a page that read them.
    server.refuse[SAVE] = { ...SAYS.agreeToTexts, message: "Agree to the email wording first." };
    save();
    await screen.findByText(/The wording for text message reminders has changed/);
    expect(field(AGREE).checked).toBe(false);
    expect(field(AGREE_TO_EMAIL).checked).toBe(true);

    fireEvent.click(field(AGREE));
    server.refuse[SAVE] = {
      ...SAYS.agreeToEmail,
      message: "Agree to the text message wording first.",
    };
    save();
    await screen.findByText(/The wording for email reminders has changed/);
    expect(field(AGREE_TO_EMAIL).checked).toBe(false);
    expect(field(AGREE).checked).toBe(true);
  });

  it("goes by the server's code when both were asked to be on: texts stopped while email is being agreed to", async () => {
    await open(TEXTS_ON);
    fireEvent.click(field(EMAIL_ME));
    fireEvent.click(field(AGREE_TO_EMAIL));
    server.reminders = loaded(texts("ready", NUMBER), { sms: { on: false, stopped: "reply" } });
    server.refuse[SAVE] = SAYS.agreeToTexts;
    save();

    // Not the email wording: that was agreed to as it stands.
    await byText().findByText(SAYS.agreeToTexts.message);
    expect(sent[0]?.body).toMatchObject({
      email: { on: true, agreedTo: EMAIL_AGREEMENT_VERSION },
      sms: { on: true },
    });
    expect(screen.queryByText(/The wording for/)).toBeNull();
    expect(field(AGREE_TO_EMAIL).checked).toBe(true);
    await waitFor(() => expect(field(AGREE).checked).toBe(false));
    expect(read).toEqual(["/api/reminders", "/api/reminders"]);
  });

  it("goes by the server's code when both were asked to be on: the email wording has changed", async () => {
    await open(CONFIRMED);
    fireEvent.click(field(EMAIL_ME));
    fireEvent.click(field(AGREE_TO_EMAIL));
    fireEvent.click(field(TEXT_ME));
    fireEvent.click(field(AGREE));
    server.refuse[SAVE] = SAYS.agreeToEmail;
    save();

    await screen.findByText(/The wording for email reminders has changed/);
    expect(field(AGREE_TO_EMAIL).checked).toBe(false);
    // The tick for texts stands: their wording was not the one refused.
    expect(field(AGREE).checked).toBe(true);
    expect(screen.queryByText(SAYS.agreeToEmail.message)).toBeNull();
  });

  it("goes by the server's code when both were asked to be on: the text message wording has changed", async () => {
    await open(CONFIRMED);
    fireEvent.click(field(EMAIL_ME));
    fireEvent.click(field(AGREE_TO_EMAIL));
    fireEvent.click(field(TEXT_ME));
    fireEvent.click(field(AGREE));
    server.refuse[SAVE] = SAYS.agreeToTexts;
    save();

    await screen.findByText(/The wording for text message reminders has changed/);
    expect(field(AGREE).checked).toBe(false);
    expect(field(AGREE_TO_EMAIL).checked).toBe(true);
  });

  it("says under the email heading when it is email the server wants agreement for", async () => {
    await open(loaded(texts("ready", NUMBER), { email: { on: true, stopped: null } }));
    // The link in a reminder email is used while this page sits open.
    server.reminders = loaded(texts("ready", NUMBER), { email: { on: false, stopped: "link" } });
    server.refuse[SAVE] = SAYS.agreeToEmail;
    save();
    const why = await under("By email").findByText(SAYS.agreeToEmail.message);
    expect(why.closest('[role="alert"]')).not.toBeNull();
    expect(byText().queryByRole("alert")).toBeNull();
    expect(
      screen.getByText('Nothing was saved. The reason is under "By email", above.'),
    ).toBeTruthy();
  });

  it("says it once when texts were taken out of service meanwhile, and says aloud that nothing was saved", async () => {
    await open(CONFIRMED);
    fireEvent.click(field(TEXT_ME));
    fireEvent.click(field(AGREE));
    setTime(MORNING, "06:40");
    server.reminders = NOT_SET_UP;
    server.refuse[SAVE] = SAYS.notAvailable;
    save();

    // The page itself now says that texts are not available, in the server's very
    // words, where the number's standing is said. Not a second time in red beside it.
    const pointer = await screen.findByText(
      'Nothing was saved. The reason is under "By text message", above.',
    );
    await waitFor(() => expect(byText().queryAllByRole("checkbox")).toEqual([]));
    expect(standing(SAYS.notAvailable.message)).not.toBeNull();
    expect(screen.getAllByText(SAYS.notAvailable.message)).toHaveLength(1);
    expect(byText().queryByRole("alert")).toBeNull();
    // So the line by Save is the one said aloud this time.
    expect(pointer.getAttribute("role")).toBe("alert");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(field(`${MORNING} time`).value).toBe("06:40");

    server.refuse[SAVE] = undefined;
    save();
    await screen.findByText("Saved.");
    expect(textsIn(sent[1])).toEqual({ on: false });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["the number was removed", SAYS.addANumber, NO_NUMBER],
    ["the number was replaced and is not confirmed", SAYS.confirmFirst, UNCONFIRMED],
  ])(
    "says why under their heading, and shows where things stand, when %s meanwhile",
    async (_, said, now) => {
      await open(CONFIRMED);
      fireEvent.click(field(TEXT_ME));
      fireEvent.click(field(AGREE));
      setTime(MORNING, "06:40");
      server.reminders = now;
      server.refuse[SAVE] = said;
      save();

      // Under the heading, aloud, and once.
      const why = await byText().findByText(said.message);
      expect(why.closest('[role="alert"]')).not.toBeNull();
      const pointer = screen.getByText(
        'Nothing was saved. The reason is under "By text message", above.',
      );
      expect(pointer.closest('[role="alert"]')).toBeNull();
      expect(screen.queryByText(/The wording for/)).toBeNull();
      // The switch has gone, with the number it was for.
      await waitFor(() => expect(byText().queryAllByRole("checkbox")).toEqual([]));
      expect(field(`${MORNING} time`).value).toBe("06:40");

      // Saving now says texts are off, and goes through.
      server.refuse[SAVE] = undefined;
      save();
      await screen.findByText("Saved.");
      expect(textsIn(sent[1])).toEqual({ on: false });
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it("says under the email heading when it is email that cannot be switched on", async () => {
    await open(CONFIRMED);
    fireEvent.click(field(EMAIL_ME));
    fireEvent.click(field(AGREE_TO_EMAIL));
    server.refuse[SAVE] = SAYS.emailNotAvailable;
    save();
    const why = await under("By email").findByText(SAYS.emailNotAvailable.message);
    expect(why.closest('[role="alert"]')).not.toBeNull();
    expect(byText().queryByRole("alert")).toBeNull();
  });

  it("stops saying why once the number has been dealt with", async () => {
    await open(CONFIRMED);
    fireEvent.click(field(TEXT_ME));
    fireEvent.click(field(AGREE));
    server.reminders = UNCONFIRMED;
    server.refuse[SAVE] = SAYS.confirmFirst;
    save();
    await byText().findByText(SAYS.confirmFirst.message);
    await screen.findByLabelText(CODE_LABEL);

    type(CODE_LABEL, CODE);
    press("Confirm");
    await screen.findByText(/is confirmed/);
    expect(screen.queryByText(SAYS.confirmFirst.message)).toBeNull();
    expect(screen.queryByText(/Nothing was saved/)).toBeNull();
    // And the switch is off again, to be agreed to afresh.
    expect(field(TEXT_ME).checked).toBe(false);
  });

  it("shows any other answer by the Save button, as before", async () => {
    await open(CONFIRMED);
    server.refuse[SAVE] = SAYS.broken;
    save();
    await alertSaying(SAYS.broken.message);
    expect(byText().queryByRole("alert")).toBeNull();
    expect(under("By email").queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/The reason is under/)).toBeNull();
  });
});

describe("something worrying typed where the number or the code goes", () => {
  const WORRYING = "I want to kill myself";

  it("shows the helplines when the number's button is pressed, whatever the server answers, and they stay", async () => {
    await open(NO_NUMBER);
    type(NUMBER_LABEL, WORRYING);
    // Typing alone shows nothing: the words are read when a button is pressed.
    expect(helplines()).toBeNull();
    server.refuse[GIVE] = SAYS.notANumber;
    press("Text me a code");
    const shown = helplines();
    expect(shown).not.toBeNull();
    expect(within(shown as HTMLElement).getByText("Call 9-8-8")).toBeTruthy();
    expect((shown as HTMLElement).closest('[role="alert"]')).not.toBeNull();
    await alertSaying(SAYS.notANumber.message);

    server.refuse[GIVE] = undefined;
    type(NUMBER_LABEL, TYPED);
    press("Text me a code");
    await screen.findByText(`We texted a code to ${SHOWN}.`);
    expect(helplines()).not.toBeNull();
  });

  it("shows them when Confirm is pressed", async () => {
    await open(UNCONFIRMED);
    type(CODE_LABEL, WORRYING);
    server.refuse[CONFIRM] = SAYS.notSixDigits;
    pressEnterIn(field(CODE_LABEL));
    expect(helplines()).not.toBeNull();
    await alertSaying(SAYS.notSixDigits.message);
  });

  it("shows them when Save is pressed, though Save sends none of it", async () => {
    await open(NO_NUMBER);
    type(NUMBER_LABEL, WORRYING);
    save();
    expect(helplines()).not.toBeNull();
    await screen.findByText("Saved.");
    expect(JSON.stringify(sent)).not.toContain("kill");
  });

  it("shows nothing of the kind for a number and a code", async () => {
    await open(NO_NUMBER);
    type(NUMBER_LABEL, TYPED);
    press("Text me a code");
    await screen.findByText(`We texted a code to ${SHOWN}.`);
    type(CODE_LABEL, CODE);
    press("Confirm");
    await screen.findByText(/is confirmed/);
    save();
    await screen.findByText("Saved.");
    expect(helplines()).toBeNull();
  });
});

describe("keeping the number steps and the page's Save apart", () => {
  /** Changes things on the rest of the page and leaves them unsaved. */
  function chooseWithoutSaving() {
    setTime(MORNING, "05:45");
    fireEvent.click(field("Evening reflection"));
    setTime("Evening reflection", "23:10");
    fireEvent.click(field(EMAIL_ME));
    fireEvent.click(field(AGREE_TO_EMAIL));
  }
  function nothingChosenIsLost() {
    expect(field(`${MORNING} time`).value).toBe("05:45");
    expect(field("Evening reflection").checked).toBe(true);
    expect(field("Evening reflection time").value).toBe("23:10");
    expect(field(EMAIL_ME).checked).toBe(true);
    expect(field(AGREE_TO_EMAIL).checked).toBe(true);
  }

  it("keeps what is being chosen elsewhere on the page through every step with the number", async () => {
    await open(NO_NUMBER);
    chooseWithoutSaving();

    type(NUMBER_LABEL, TYPED);
    press("Text me a code");
    await screen.findByText(`We texted a code to ${SHOWN}.`);
    nothingChosenIsLost();

    press("Send a new code");
    await screen.findByText(/We texted a new code/);
    nothingChosenIsLost();

    type(CODE_LABEL, "111111");
    server.refuse[CONFIRM] = SAYS.codeExpired;
    press("Confirm");
    await screen.findByText(SAYS.codeExpired.message);
    nothingChosenIsLost();

    server.refuse[CONFIRM] = undefined;
    type(CODE_LABEL, CODE);
    press("Confirm");
    await screen.findByText(/is confirmed/);
    nothingChosenIsLost();

    press("Remove this number");
    press("Remove");
    await screen.findByText(/has been removed/);
    nothingChosenIsLost();

    // None of it was saved by any of those, and all of it is saved by Save.
    expect(saves()).toEqual([]);
    save();
    await screen.findByText("Saved.");
    expect(saves().map((request) => request.body)).toEqual([
      {
        timeZone: TORONTO,
        morning: { on: true, at: "05:45" },
        evening: { on: true, at: "23:10" },
        email: { on: true, agreedTo: EMAIL_AGREEMENT_VERSION },
        sms: { on: false },
      },
    ]);
  });

  it("does the number step, and does not save the page, when Enter is pressed in the number", async () => {
    await open(NO_NUMBER);
    chooseWithoutSaving();
    const number = field(NUMBER_LABEL);
    // The field belongs to a form of its own, and so does its button.
    expect(number.form).not.toBeNull();
    expect(number.form).not.toBe(pageForm());
    expect(button("Text me a code").form).toBe(number.form);
    expect(Array.from(pageForm().elements)).not.toContain(number);

    type(NUMBER_LABEL, TYPED);
    pressEnterIn(field(NUMBER_LABEL));
    await screen.findByText(`We texted a code to ${SHOWN}.`);
    expect(sent).toEqual([
      { method: "PUT", path: "/api/reminders/phone", body: { number: TYPED } },
    ]);
    nothingChosenIsLost();
    expect(screen.queryByText("Saved.")).toBeNull();
  });

  it("does the code step, and does not save the page, when Enter is pressed in the code", async () => {
    await open(UNCONFIRMED);
    chooseWithoutSaving();
    const code = field(CODE_LABEL);
    expect(code.form).not.toBeNull();
    expect(code.form).not.toBe(pageForm());
    expect(button("Confirm").form).toBe(code.form);
    expect(Array.from(pageForm().elements)).not.toContain(code);
    // Nor do the buttons beside it belong to the page's form as things that save it.
    for (const name of ["Send a new code", "Use a different number", "Remove this number"]) {
      expect(button(name).type, name).toBe("button");
    }

    type(CODE_LABEL, CODE);
    pressEnterIn(field(CODE_LABEL));
    await screen.findByText(/is confirmed/);
    expect(sent).toEqual([
      { method: "POST", path: "/api/reminders/phone/confirm", body: { code: CODE } },
    ]);
    nothingChosenIsLost();
    expect(screen.queryByText("Saved.")).toBeNull();
  });

  it("does not save while a number step is on its way, nor take a number step while saving", async () => {
    await open(UNCONFIRMED);
    type(CODE_LABEL, CODE);
    let letGo = holdRequests();
    press("Confirm");
    await screen.findByRole("button", { name: "Confirming…" });
    expect(button("Save").disabled).toBe(true);
    // Even pressed some other way, nothing is saved under a step still on its way.
    fireEvent.submit(pageForm());
    expect(sent).toHaveLength(1);
    letGo();
    await screen.findByText(/is confirmed/);
    expect(button("Save").disabled).toBe(false);

    letGo = holdRequests();
    save();
    await screen.findByRole("button", { name: "Saving…" });
    for (const name of ["Change number", "Remove this number"]) {
      expect(button(name).matches(":disabled"), name).toBe(true);
    }
    expect(field(TEXT_ME).matches(":disabled")).toBe(true);
    letGo();
    await screen.findByText("Saved.");
    expect(button("Change number").matches(":disabled")).toBe(false);
    expect(sent).toHaveLength(2);
  });

  it("leaves a 'Saved.' that is still true, and takes back a refusal that is not", async () => {
    await open(CONFIRMED);
    fireEvent.click(field(TEXT_ME));
    save();
    expect(screen.getByRole("alert").textContent).toMatch(
      /^Tick the box to agree to get these texts/,
    );

    // The number is removed instead: there is no longer a box to tick.
    press("Remove this number");
    press("Remove");
    await screen.findByText(/has been removed/);
    expect(screen.queryByText(/Tick the box/)).toBeNull();
    expect(sent).toHaveLength(1);
  });
});
