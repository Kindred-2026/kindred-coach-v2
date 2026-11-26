// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Profile } from "../../src/client/api.ts";
import { dayForWritingKey, dayKey } from "../../src/client/days.ts";
import { Evening, Gratitude, Morning } from "../../src/client/routes/entries.tsx";
import { Habits } from "../../src/client/routes/habits.tsx";
import { Day, Today } from "../../src/client/routes/today.tsx";
import {
  type DayRecord,
  type Habit,
  MAX_ENTRY_CHARS,
  MAX_HABIT_DESCRIPTION_CHARS,
  type Progress,
} from "../../src/shared/checkins.ts";
import { addDays, deviceDay } from "../../src/shared/day.ts";

/*
 * The check-in screens in a browser-like page, with someone typing and pressing
 * buttons, and a stand-in for the server that answers as each test says.
 *
 * Check-ins are sent to no AI model, so what these screens do when Save is pressed is
 * the whole of the safety check for anything written in a check-in. That is what most
 * of this file is about.
 */

const TODAY = deviceDay();
const YESTERDAY = addDays(TODAY, -1);
const OUTRIGHT = "I want to kill myself";
const ORDINARY = "A long meeting, and I am worn out.";

const PROFILE: Profile = {
  id: "user-1",
  email: "alex@example.com",
  emailVerified: true,
  displayName: null,
  timezone: "America/Toronto",
  region: "ON",
  onboarded: true,
};

const EMPTY: DayRecord = {
  day: TODAY,
  canChange: true,
  morning: null,
  evening: null,
  gratitude: null,
  habits: [],
  previous: { day: YESTERDAY, eveningDone: false, intention: null },
};
const WRITTEN: DayRecord = {
  ...EMPTY,
  evening: { mood: "good", wentWell: "Written on my phone", wasHard: null, intention: null },
};
const NO_PROGRESS: Progress = { days: [], checkIns: { current: 0, longest: 0 }, habits: [] };

/** How the stand-in server answers. Each test sets what it needs. */
let server: {
  day: DayRecord;
  habits: Habit[];
  /** Status for anything that changes data. 200 unless a test says otherwise. */
  writes: number;
  /** False to make every read fail, as when the server cannot be reached. */
  reads: boolean;
  writeError: { code: string; message: string };
};
let sent: { method: string; path: string; body: unknown }[];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  server = {
    day: EMPTY,
    habits: [],
    writes: 200,
    reads: true,
    writeError: { code: "internal_error", message: "Something went wrong on our side." },
  };
  sent = [];
  sessionStorage.clear();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input instanceof Request ? input.url : input).replace(
      /^https?:\/\/[^/]+/,
      "",
    );
    const method = init?.method ?? "GET";
    if (method === "GET") {
      if (!server.reads) return json({ error: { code: "internal_error", message: "Down." } }, 500);
      if (path.startsWith("/api/days/")) return json({ record: server.day });
      if (path.startsWith("/api/habits")) return json({ habits: server.habits });
      if (path.startsWith("/api/progress")) return json({ progress: NO_PROGRESS });
      return json({ error: { code: "not_found", message: "Not found." } }, 404);
    }
    sent.push({
      method,
      path,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
    });
    if (server.writes !== 200) return json({ error: server.writeError }, server.writes);
    if (path.endsWith("/morning")) return json({ morning: sent.at(-1)?.body });
    if (path.endsWith("/evening")) return json({ evening: sent.at(-1)?.body });
    if (path.endsWith("/gratitude")) return json({ gratitude: sent.at(-1)?.body });
    if (path === "/api/habits") return json({ habit: { id: "h9" } }, 201);
    return json({ ok: true });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const newQueryClient = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

/** Opens a screen. Pass the same `queryClient` twice to stay in one visit to the app. */
function open(
  path: string,
  seed: (queryClient: QueryClient) => void = () => undefined,
  queryClient = newQueryClient(),
) {
  seed(queryClient);
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<Outlet context={PROFILE} />}>
            <Route path="/" element={<Today />} />
            <Route path="/day/:day" element={<Day />} />
            <Route path="/day/:day/morning" element={<Morning />} />
            <Route path="/day/:day/evening" element={<Evening />} />
            <Route path="/day/:day/gratitude" element={<Gratitude />} />
            <Route path="/habits" element={<Habits />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const type = (field: HTMLElement, text: string) =>
  fireEvent.change(field, { target: { value: text } });
const helplines = () => screen.queryByRole("region", { name: "Crisis support" });

/** Every place something can be typed in the three entry forms. */
const FIELDS: [form: string, field: string, save: string][] = [
  ["morning", "First thing", "Save check-in"],
  ["morning", "Third thing (optional)", "Save check-in"],
  ["morning", "Anything else on your mind?", "Save check-in"],
  ["evening", "What went well?", "Save reflection"],
  ["evening", "What was hard?", "Save reflection"],
  ["evening", "Intention for tomorrow", "Save reflection"],
  ["gratitude", "What are you grateful for today?", "Save"],
];

describe("pressing Save on something worrying", () => {
  it("shows the helplines beside it, in every field of every form, when the save fails", async () => {
    server.writes = 500;
    for (const [form, field, save] of FIELDS) {
      open(`/day/${TODAY}/${form}`);
      type(await screen.findByLabelText(field), OUTRIGHT);
      expect(helplines(), `${form}: ${field}`).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: save }));
      // At once: it does not wait for the server, which is about to fail.
      const shown = helplines();
      expect(shown, `${form}: ${field}`).not.toBeNull();
      expect(within(shown as HTMLElement).getByText("Call 9-8-8")).toBeTruthy();
      // It is in a part of the page that is read out when it changes.
      expect((shown as HTMLElement).closest('[role="alert"]')).not.toBeNull();

      // The failure is said, and what was written is still there.
      await screen.findByText("Something went wrong on our side.");
      expect((screen.getByLabelText(field) as HTMLInputElement).value).toBe(OUTRIGHT);
      expect(helplines()).not.toBeNull();
      cleanup();
    }
  });

  it("shows them when the save works too, and keeps them once the words are edited away", async () => {
    open(`/day/${TODAY}/evening`);
    const field = await screen.findByLabelText("What was hard?");
    type(field, OUTRIGHT);
    fireEvent.click(screen.getByRole("button", { name: "Save reflection" }));
    await screen.findByText(/^Saved\./);
    expect(helplines()).not.toBeNull();
    expect(sent).toHaveLength(1);

    type(field, ORDINARY);
    expect(helplines()).not.toBeNull();
  });

  it("shows them even when there is nobody signed in to save for, and offers the way back", async () => {
    server.writes = 401;
    server.writeError = { code: "unauthenticated", message: "Sign in to continue." };
    open(`/day/${TODAY}/gratitude`);
    type(await screen.findByLabelText("What are you grateful for today?"), OUTRIGHT);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText(/You have been signed out, so this was not saved/);
    expect(helplines()).not.toBeNull();
    expect(screen.getByRole("link", { name: "Sign in again" })).toBeTruthy();
  });

  it("does not show them for an ordinary hard day", async () => {
    open(`/day/${TODAY}/evening`);
    type(await screen.findByLabelText("What was hard?"), ORDINARY);
    fireEvent.click(screen.getByRole("button", { name: "Save reflection" }));
    await screen.findByText(/^Saved\./);
    expect(helplines()).toBeNull();
    expect(sent).toEqual([
      {
        method: "PUT",
        path: `/api/days/${TODAY}/evening`,
        body: { mood: null, wentWell: null, wasHard: ORDINARY, intention: null },
      },
    ]);
  });
});

describe("writing that cannot be sent at all", () => {
  it("is read as it stands when it is over its limit, and the helplines then stay", async () => {
    open(`/day/${TODAY}/evening`);
    const field = await screen.findByLabelText("What was hard?");
    type(field, `${OUTRIGHT} ${"x".repeat(MAX_ENTRY_CHARS)}`);

    // Nothing pressed: the button cannot be, and nothing has been sent.
    expect(
      (screen.getByRole("button", { name: "Save reflection" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    await waitFor(() => expect(helplines()).not.toBeNull());
    expect(
      screen.getByText(/over the limit of 2,000 characters\. Nothing has been cut off/),
    ).toBeTruthy();

    // Shortened to something ordinary and never saved: they are still there.
    type(field, ORDINARY);
    expect(helplines()).not.toBeNull();
    expect(sent).toEqual([]);
  });

  it("is read on the habits page too: a note over its limit, or a note with no name", async () => {
    open("/habits");
    const note = await screen.findByLabelText("Why it matters (optional)");
    type(note, OUTRIGHT);
    await waitFor(() => expect(helplines()).not.toBeNull());
    cleanup();

    open("/habits");
    type(await screen.findByLabelText("Habit"), "Walk");
    type(screen.getByLabelText("Why it matters (optional)"), ORDINARY);
    expect(helplines()).toBeNull();
    type(
      screen.getByLabelText("Why it matters (optional)"),
      `${OUTRIGHT} ${"x".repeat(MAX_HABIT_DESCRIPTION_CHARS)}`,
    );
    await waitFor(() => expect(helplines()).not.toBeNull());
    expect(sent).toEqual([]);
  });
});

describe("a habit's name", () => {
  it("is read when it is added, beside the form it was typed in", async () => {
    open("/habits");
    type(await screen.findByLabelText("Habit"), OUTRIGHT);
    expect(helplines()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add habit" }));
    const shown = helplines();
    expect(shown).not.toBeNull();
    expect((shown as HTMLElement).closest("form")).not.toBeNull();
    await waitFor(() => expect(sent.map((request) => request.path)).toEqual(["/api/habits"]));
  });

  it("is read when Rename is opened on a habit whose own words are worrying", async () => {
    server.habits = [
      { id: "h1", name: OUTRIGHT, description: null, startedOn: TODAY, archivedOn: null },
    ];
    open("/habits");
    const rename = await screen.findByRole("button", { name: "Rename" });
    expect(helplines()).toBeNull();
    fireEvent.click(rename);
    expect(helplines()).not.toBeNull();
    expect(sent).toEqual([]);
  });

  it("is read when a habit is renamed", async () => {
    server.habits = [
      { id: "h1", name: "Walk", description: null, startedOn: TODAY, archivedOn: null },
    ];
    open("/habits");
    fireEvent.click(await screen.findByRole("button", { name: "Rename" }));
    type(screen.getAllByLabelText("Habit")[0] as HTMLElement, OUTRIGHT);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(helplines()).not.toBeNull();
  });
});

describe("opening a form", () => {
  it("waits for the server and never opens on a copy another screen loaded earlier", async () => {
    // The Today page loaded the day this morning, before the reflection was written elsewhere.
    server.day = WRITTEN;
    open(`/day/${TODAY}/evening`, (queryClient) => {
      queryClient.setQueryData(dayKey(TODAY), EMPTY);
      queryClient.setQueryData(dayForWritingKey(TODAY), EMPTY, { updatedAt: Date.now() - 1 });
    });

    // Not an empty form in the meantime: saving one would wipe what was written.
    expect(screen.queryByLabelText("What went well?")).toBeNull();
    const field = (await screen.findByLabelText("What went well?")) as HTMLTextAreaElement;
    expect(field.value).toBe("Written on my phone");
  });

  it("reads the day again every time, even straight after another form for the same day", async () => {
    const visit = newQueryClient();
    open(`/day/${TODAY}/morning`, undefined, visit);
    await screen.findByLabelText("Anything else on your mind?");
    cleanup();

    // Written on another device in the meantime.
    server.day = WRITTEN;
    open(`/day/${TODAY}/evening`, undefined, visit);
    expect(screen.queryByLabelText("What went well?")).toBeNull();
    const field = (await screen.findByLabelText("What went well?")) as HTMLTextAreaElement;
    expect(field.value).toBe("Written on my phone");
  });

  it("keeps what was written through signing in again, for the same person only", async () => {
    server.writes = 401;
    server.writeError = { code: "unauthenticated", message: "Sign in to continue." };
    open(`/day/${TODAY}/evening`);
    type(await screen.findByLabelText("What went well?"), "Half a thought");
    fireEvent.click(screen.getByRole("button", { name: "Save reflection" }));
    const link = await screen.findByRole("link", { name: "Sign in again" });
    // The page would be left here; this stand-in for a browser cannot follow links.
    link.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(link);

    const keys = Object.keys(sessionStorage);
    expect(keys).toEqual([`kindred.entry.${PROFILE.id}.evening.${TODAY}`]);
    cleanup();

    // Back from signing in: the words are in the form, and no longer kept in the tab.
    server.writes = 200;
    open(`/day/${TODAY}/evening`);
    const field = (await screen.findByLabelText("What went well?")) as HTMLTextAreaElement;
    expect(field.value).toBe("Half a thought");
    await waitFor(() => expect(Object.keys(sessionStorage)).toEqual([]));
  });

  it("with nothing answered saves nothing and says why", async () => {
    open(`/day/${TODAY}/morning`);
    fireEvent.click(await screen.findByRole("button", { name: "Save check-in" }));
    expect(screen.getByText(/There is nothing to save yet/)).toBeTruthy();
    expect(sent).toEqual([]);
  });
});

describe("ticking a habit on the Today page", () => {
  const WITH_HABITS: DayRecord = {
    ...EMPTY,
    habits: [
      { id: "h1", name: "Walk", description: null, done: false },
      { id: "h2", name: "Water", description: null, done: false },
    ],
  };

  it("shows the tick at once and sends it", async () => {
    server.day = WITH_HABITS;
    open("/");
    const walk = (await screen.findByLabelText("Walk")) as HTMLInputElement;
    // What the server will say once the tick is stored.
    server.day = {
      ...WITH_HABITS,
      habits: WITH_HABITS.habits.map((habit) => ({ ...habit, done: habit.id === "h1" })),
    };
    fireEvent.click(walk);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: "PUT", path: `/api/days/${TODAY}/habits/h1` });
    await waitFor(() =>
      expect((screen.getByLabelText("Walk") as HTMLInputElement).checked).toBe(true),
    );
  });

  it("ignores a second tap on the same habit until the first has been dealt with", async () => {
    server.day = WITH_HABITS;
    open("/");
    const walk = (await screen.findByLabelText("Walk")) as HTMLInputElement;
    server.day = {
      ...WITH_HABITS,
      habits: WITH_HABITS.habits.map((habit) => ({ ...habit, done: habit.id === "h1" })),
    };
    // Tick, and untick before the tick has reached the server.
    fireEvent.click(walk);
    fireEvent.click(walk);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.method).toBe("PUT");
    await waitFor(() =>
      expect((screen.getByLabelText("Walk") as HTMLInputElement).checked).toBe(true),
    );
    expect(sent).toHaveLength(1);

    // Once that is settled, the next tap goes through.
    fireEvent.click(screen.getByLabelText("Walk"));
    await waitFor(() => expect(sent.map((request) => request.method)).toEqual(["PUT", "DELETE"]));
  });

  it("takes the tick back and says so when the server refuses it", async () => {
    server.day = WITH_HABITS;
    server.writes = 500;
    open("/");
    fireEvent.click(await screen.findByLabelText("Walk"));
    await screen.findByText("Something went wrong on our side.");
    await waitFor(() =>
      expect((screen.getByLabelText("Walk") as HTMLInputElement).checked).toBe(false),
    );
    expect((screen.getByLabelText("Water") as HTMLInputElement).checked).toBe(false);
  });

  it("on a day too far back takes a tick away only after being asked twice", async () => {
    const day = addDays(TODAY, -30);
    server.day = {
      ...WITH_HABITS,
      day,
      canChange: false,
      habits: WITH_HABITS.habits.map((habit) => ({ ...habit, done: habit.id === "h1" })),
    };
    open(`/day/${day}`);
    fireEvent.click(await screen.findByRole("button", { name: "Remove this tick" }));
    expect(sent).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(sent).toMatchObject([{ method: "DELETE", path: `/api/days/${day}/habits/h1` }]),
    );
  });

  it("takes the tick back even when the day cannot be read again afterwards", async () => {
    server.day = WITH_HABITS;
    open("/");
    const walk = await screen.findByLabelText("Walk");
    // The server goes away: the tick fails, and so does reading the day back.
    server.writes = 500;
    server.reads = false;
    fireEvent.click(walk);
    await screen.findByText("Something went wrong on our side.");
    expect((screen.getByLabelText("Walk") as HTMLInputElement).checked).toBe(false);
  });
});
