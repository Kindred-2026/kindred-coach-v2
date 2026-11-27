import type { Db, User } from "@kindred/db";
import type { Context } from "hono";
import type { EmailBinding } from "./reminders/email.ts";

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
  /** Cloudflare Email Sending. Used only for the reminders a person switched on. */
  EMAIL: EmailBinding;
  /** The address reminders are sent from, on a domain set up for sending. */
  EMAIL_FROM: string;
  /** The sender's mailing address, one line. Anti-spam law wants it in every email. */
  POSTAL_ADDRESS: string;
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
