import { createDb, type Db } from "@kindred/db";
import { createMiddleware } from "hono/factory";
import pg from "pg";
import type { AppEnv } from "./env.ts";
import { describeError, log } from "./log.ts";

/**
 * A connection that drops while nothing is waiting on it reports the failure as an
 * "error" event. With no listener that event is thrown as an uncaught exception.
 * The next query on the connection fails in the normal way, so logging is enough.
 */
function connect(connectionString: string): pg.Client {
  const client = new pg.Client({ connectionString });
  client.on("error", (err) => log.warn("db.connection_error", describeError(err)));
  return client;
}

/**
 * Gives each request one database connection, opened on first use and closed when
 * the response is done. Hyperdrive keeps the real connections pooled, so this is cheap.
 */
export const dbMiddleware = createMiddleware<AppEnv>(async (c, next) => {
  let client: pg.Client | undefined;
  let db: Promise<Db> | undefined;

  c.set("db", () => {
    db ??= (async () => {
      client = connect(c.env.HYPERDRIVE.connectionString);
      await client.connect();
      return createDb(client);
    })();
    return db;
  });

  try {
    await next();
  } finally {
    if (client) await client.end().catch(() => undefined);
  }
});

/** For work outside a request, such as scheduled jobs. */
export async function withDb<T>(connectionString: string, fn: (db: Db) => Promise<T>): Promise<T> {
  const client = connect(connectionString);
  await client.connect();
  try {
    return await fn(createDb(client));
  } finally {
    await client.end().catch(() => undefined);
  }
}
