import { accountDeletions, createDb, users } from "@kindred/db";
import pg from "pg";
import { inject } from "vitest";
import type { ChatEvent } from "../src/shared/chat.ts";
import { CONSENT_VERSION } from "../src/shared/legal.ts";
import { createApp } from "../src/worker/app.ts";
import type { Bindings } from "../src/worker/env.ts";
import { ANTHROPIC_API_KEY, createFakeAnthropic } from "./fake-anthropic.ts";
import {
  AUTH0_DOMAIN,
  CLIENT_ID,
  CLIENT_SECRET,
  createFakeAuth0,
  type FakeAuth0,
  type FakeIdentity,
} from "./fake-auth0.ts";

export const APP_ORIGIN = "https://app.test";

/** A tiny browser: remembers cookies between requests and sends them back. */
export class Browser {
  readonly cookies = new Map<string, string>();
  /** The raw Set-Cookie headers from the most recent response. */
  lastSetCookies: string[] = [];

  constructor(
    private readonly app: ReturnType<typeof createApp>,
    private readonly env: Bindings,
  ) {}

  async request(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (this.cookies.size > 0) {
      headers.set("cookie", [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "));
    }
    const res = await this.app.request(`${APP_ORIGIN}${path}`, { ...init, headers }, this.env);
    this.lastSetCookies = res.headers.getSetCookie();
    for (const line of this.lastSetCookies) {
      const [pair = "", ...attributes] = line.split(";").map((part) => part.trim());
      const separator = pair.indexOf("=");
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      const expired = attributes.some((a) => a.toLowerCase() === "max-age=0");
      if (expired || value === "") this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return res;
  }

  /** A state-changing request as the app's own pages would send it. */
  send(method: string, path: string, body?: unknown): Promise<Response> {
    return this.request(path, {
      method,
      headers: {
        origin: APP_ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
}

export async function createHarness(options: { auth0Domain?: string } = {}) {
  const databaseUrl = inject("databaseUrl");
  const auth0: FakeAuth0 = await createFakeAuth0();
  const anthropic = createFakeAnthropic();
  // The app's whole network: each outside company is played by its stand-in.
  const network: typeof fetch = (input, init) => {
    const host = new URL(input instanceof Request ? input.url : input).host;
    return host === anthropic.host ? anthropic.fetch(input, init) : auth0.fetch(input, init);
  };
  const app = createApp({ fetch: network });
  const env: Bindings = {
    HYPERDRIVE: { connectionString: databaseUrl },
    APP_BASE_URL: APP_ORIGIN,
    AUTH0_DOMAIN: options.auth0Domain ?? AUTH0_DOMAIN,
    AUTH0_CLIENT_ID: CLIENT_ID,
    AUTH0_CLIENT_SECRET: CLIENT_SECRET,
    SESSION_SECRET: "test-session-secret-0123456789-abcdefghij",
    ANTHROPIC_API_KEY: ANTHROPIC_API_KEY,
  };

  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
  const db = createDb(pool);

  return {
    app,
    env,
    auth0,
    anthropic,
    db,
    browser: () => new Browser(app, env),
    /** Walks a browser through the complete sign-in round trip. */
    async signIn(browser: Browser, identity: FakeIdentity, returnTo?: string) {
      const start = await browser.request(
        `/auth/login${returnTo === undefined ? "" : `?return_to=${encodeURIComponent(returnTo)}`}`,
      );
      const authorizeUrl = start.headers.get("location") ?? "";
      const { query, sid } = auth0.approve(authorizeUrl, identity);
      const callback = await browser.request(`/auth/callback?${query}`);
      return { start, authorizeUrl, callback, sid };
    },
    /** Confirms age and agrees to the current terms, as the welcome screen does. */
    agree(browser: Browser, region = "AB") {
      return browser.send("POST", "/api/consent", {
        region,
        version: CONSENT_VERSION,
        adult: true,
        terms: true,
        healthInformation: true,
      });
    },
    /** Sends a chat message as the coach screen does and collects the events that come back. */
    async say(browser: Browser, content: string, conversationId?: string) {
      const res = await browser.send("POST", "/api/chat/messages", {
        content,
        ...(conversationId === undefined ? {} : { conversationId }),
      });
      return { res, events: res.status === 200 ? await readEvents(res) : [] };
    },
    async reset() {
      await db.delete(users);
      await db.delete(accountDeletions);
      auth0.network.down = false;
      auth0.management.authorised = true;
      auth0.deletedUsers.length = 0;
      anthropic.reset();
    },
    async close() {
      await pool.end();
    },
  };
}

/** Reads a chat response to its end and returns the events in the order they were sent. */
export async function readEvents(res: Response): Promise<ChatEvent[]> {
  const text = await res.text();
  return text
    .split("\n\n")
    .filter((block) => block.trim() !== "")
    .map((block) => {
      const event = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (!event || data === undefined) throw new Error(`Malformed event: ${block}`);
      return { event, data: JSON.parse(data) } as ChatEvent;
    });
}

export type Harness = Awaited<ReturnType<typeof createHarness>>;
