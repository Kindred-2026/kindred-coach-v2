// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Profile } from "../../src/client/api.ts";
import { Coach } from "../../src/client/routes/coach.tsx";

/*
 * The Coach screen in a browser-like page, with a stand-in for the server. These tests
 * are about the message box's draft surviving a trip away from the page, and only ever
 * coming back to the person who wrote it.
 */

const ALEX: Profile = {
  id: "user-alex",
  email: "alex@example.com",
  emailVerified: true,
  displayName: null,
  timezone: "America/Toronto",
  region: "ON",
  onboarded: true,
};
const SAM: Profile = { ...ALEX, id: "user-sam", email: "sam@example.com" };

const DRAFT = "Something I have not told anyone yet";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** How the stand-in server answers a new message. */
let sendAnswer: { status: number; code: string; message: string };

beforeEach(() => {
  sessionStorage.clear();
  // The page has no layout here, so there is nothing to scroll.
  Element.prototype.scrollIntoView = () => undefined;
  sendAnswer = { status: 401, code: "unauthenticated", message: "Sign in to continue." };
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input instanceof Request ? input.url : input).replace(
      /^https?:\/\/[^/]+/,
      "",
    );
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    if (method === "GET" && path.startsWith("/api/chat/conversations")) {
      return json({ conversations: [] });
    }
    if (method === "POST" && path === "/api/chat/messages") {
      const { status, code, message } = sendAnswer;
      return json({ error: { code, message } }, status);
    }
    return json({ error: { code: "not_found", message: "Not found." } }, 404);
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open(profile: Profile) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/coach"]}>
        <Routes>
          <Route element={<Outlet context={profile} />}>
            <Route path="/coach" element={<Coach />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const messageBox = async () =>
  (await screen.findByLabelText("Message to Kindred")) as HTMLTextAreaElement;

/** Types the draft, sends it, is told to sign in again, and follows the link. */
async function signedOutWhileWriting(profile: Profile) {
  open(profile);
  fireEvent.change(await messageBox(), { target: { value: DRAFT } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  const link = await screen.findByRole("link", { name: "Sign in again" });
  // The page would be left here; this stand-in for a browser cannot follow links.
  link.addEventListener("click", (event) => event.preventDefault());
  fireEvent.click(link);
  cleanup();
}

describe("the Coach draft kept through signing in again", () => {
  it("comes back for the person who wrote it, and is then no longer kept", async () => {
    await signedOutWhileWriting(ALEX);
    expect(Object.keys(sessionStorage)).toEqual(["kindred.draft"]);
    // Kept with its owner, not as bare words.
    expect(sessionStorage.getItem("kindred.draft")).toContain(ALEX.id);

    open(ALEX);
    expect((await messageBox()).value).toBe(DRAFT);
    await waitFor(() => expect(Object.keys(sessionStorage)).toEqual([]));
  });

  it("is never shown to another account signed in to the same tab, and is removed", async () => {
    await signedOutWhileWriting(ALEX);

    // Someone else signs in on the way back.
    open(SAM);
    const box = await messageBox();
    expect(box.value).toBe("");
    expect(screen.queryByText(DRAFT)).toBeNull();
    await waitFor(() => expect(Object.keys(sessionStorage)).toEqual([]));
    cleanup();

    // Gone for good: not waiting for Alex either.
    open(ALEX);
    expect((await messageBox()).value).toBe("");
  });

  it("is also bound to its owner on the way through a reload for new terms", async () => {
    sendAnswer = {
      status: 403,
      code: "agreement_required",
      message: "The terms have changed.",
    };
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    open(ALEX);
    fireEvent.change(await messageBox(), { target: { value: DRAFT } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    fireEvent.click(await screen.findByRole("button", { name: "Reload" }));
    expect(reload).toHaveBeenCalled();
    cleanup();

    open(SAM);
    expect((await messageBox()).value).toBe("");
    await waitFor(() => expect(Object.keys(sessionStorage)).toEqual([]));
  });

  it("drops a draft kept without an owner, as one written before this change", async () => {
    sessionStorage.setItem("kindred.draft", DRAFT);
    open(ALEX);
    expect((await messageBox()).value).toBe("");
    await waitFor(() => expect(Object.keys(sessionStorage)).toEqual([]));
  });
});
