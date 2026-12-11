// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignInSettings } from "../../src/client/components/sign-in-settings.tsx";
import type { SignInSettings as Loaded } from "../../src/shared/sign-in.ts";

/*
 * "How you sign in" on the Account page, in a browser-like page, with a stand-in for the
 * server that answers as each test says.
 *
 * The page must never invite a change the server will refuse for the person's own
 * protection, and when the server asks for a fresh sign-in the person must be shown the
 * way to one rather than an error.
 */

const APP = { id: "totp|1", kind: "app", name: null, addedAt: null } as const;
const KEY = { id: "key|1", kind: "key", name: "YubiKey", addedAt: null } as const;
const EMAIL = { id: null, kind: "email", name: null, addedAt: null } as const;

const SETTINGS: Loaded = {
  managedHere: true,
  username: "alex_r",
  passkeys: [{ id: "passkey|1", name: "Alex's phone", addedAt: "2026-11-01T10:00:00.000Z" }],
  secondSteps: [APP, EMAIL],
};

let server: { settings: Loaded | null; writes: { status: number; code: string } | null };
let sent: { method: string; path: string; body: unknown }[];
let wentTo: string[];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  server = { settings: SETTINGS, writes: null };
  sent = [];
  wentTo = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input instanceof Request ? input.url : input).replace(
      /^https?:\/\/[^/]+/,
      "",
    );
    const method = init?.method ?? "GET";
    if (method === "GET") {
      if (path === "/api/account/sign-in" && server.settings) {
        return json({ signIn: server.settings });
      }
      return json({ error: { code: "sign_in_unavailable", message: "Not available." } }, 502);
    }
    sent.push({
      method,
      path,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
    });
    if (server.writes) {
      return json(
        { error: { code: server.writes.code, message: "Refused." } },
        server.writes.status,
      );
    }
    if (method === "DELETE") return new Response(null, { status: 204 });
    if (path.endsWith("/username")) return json({ username: "new_name" });
    return json({ redirectTo: "https://auth.test/somewhere" });
  });
  vi.stubGlobal("location", {
    ...window.location,
    assign: (url: string) => void wentTo.push(url),
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <SignInSettings />
    </QueryClientProvider>,
  );
}

describe("how you sign in", () => {
  it("shows the username, the passkeys and the ways of passing the second step", async () => {
    open();
    expect(await screen.findByDisplayValue("alex_r")).toBeTruthy();
    expect(screen.getByText(/Alex's phone, added/)).toBeTruthy();
    expect(screen.getByText("A code from an authenticator app")).toBeTruthy();
    expect(screen.getByText("A code sent to your email address")).toBeTruthy();
  });

  it("offers no way to remove a second step while only two remain", async () => {
    open();
    await screen.findByText("A code from an authenticator app");
    // One Remove button: the passkey's.
    expect(screen.getAllByRole("button", { name: "Remove" })).toHaveLength(1);
  });

  it("offers to remove the ones with an id once there are more than two", async () => {
    server.settings = { ...SETTINGS, passkeys: [], secondSteps: [APP, KEY, EMAIL] };
    open();
    await screen.findByText("A security key (YubiKey)");
    // The app and the key. The code by email comes with the address and cannot be removed.
    expect(screen.getAllByRole("button", { name: "Remove" })).toHaveLength(2);
  });

  it("shows the way to sign in again when the server asks for it, not an error", async () => {
    server.writes = { status: 403, code: "sign_in_again" };
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Change my password" }));
    const link = await screen.findByRole("link", { name: "Sign in again" });
    expect(link.getAttribute("href")).toBe("/auth/login?fresh=1&return_to=%2Faccount");
    expect(wentTo).toEqual([]);
  });

  it("leaves for the sign-in provider's page to change the password", async () => {
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Change my password" }));
    await waitFor(() => expect(wentTo).toEqual(["https://auth.test/somewhere"]));
    expect(sent).toEqual([{ method: "POST", path: "/api/account/sign-in/password", body: null }]);
  });

  it("does not send a username the server would refuse", async () => {
    open();
    const input = await screen.findByDisplayValue("alex_r");
    const save = screen.getByRole("button", { name: "Save username" });
    for (const value of ["ab", "alex@example.com", "4165550100", "alex_r"]) {
      fireEvent.change(input, { target: { value } });
      expect((save as HTMLButtonElement).disabled).toBe(true);
    }
    fireEvent.change(input, { target: { value: "new_name" } });
    fireEvent.click(save);
    await waitFor(() =>
      expect(sent).toEqual([
        { method: "PUT", path: "/api/account/sign-in/username", body: { username: "new_name" } },
      ]),
    );
  });

  it("says a login held by another company is changed there, and offers nothing to press", async () => {
    server.settings = { managedHere: false, username: null, passkeys: [], secondSteps: [] };
    open();
    expect(await screen.findByText(/You sign in through another company/)).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("offers to try again when the settings cannot be loaded", async () => {
    server.settings = null;
    open();
    expect(await screen.findByText("Your sign-in settings could not be loaded.")).toBeTruthy();
    server.settings = SETTINGS;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByDisplayValue("alex_r")).toBeTruthy();
  });
});
