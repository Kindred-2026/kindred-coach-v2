import type { Db, User } from "@kindred/db";
import type { Context } from "hono";

/** Everything the Worker reads from its environment. Declared in wrangler.jsonc. */
export interface Bindings {
  HYPERDRIVE: { connectionString: string };
  /** Public origin of the app, for example https://app.example.com. No trailing slash. */
  APP_BASE_URL: string;
  AUTH0_DOMAIN: string;
  AUTH0_CLIENT_ID: string;
  AUTH0_CLIENT_SECRET: string;
  /** Encrypts the session cookie. At least 32 random characters. */
  SESSION_SECRET: string;
  /** Anthropic API key. Used only for the coach's replies and the safety screen. */
  ANTHROPIC_API_KEY: string;
}

export interface Variables {
  requestId: string;
  /** Opens this request's database connection on first use. */
  db: () => Promise<Db>;
  /** Set by `requireUser`. */
  user: User;
}

export type AppEnv = { Bindings: Bindings; Variables: Variables };
export type AppContext = Context<AppEnv>;
