import { createDb, type Db } from "@kindred/db";
import { createMiddleware } from "hono/factory";
import pg from "pg";
import type { AppEnv } from "./env.ts";
import { describeError, log } from "./log.ts";

/** How long the database is given to accept a new connection. */
const CONNECT_TIMEOUT = 10 * 1000;
/** How long the database is given to answer one query. */
const QUERY_TIMEOUT = 20 * 1000;

/**
 * Opens one connection and returns it with the function that closes it.
 *
 * A connection that drops while nothing is waiting on it reports the failure as an
 * "error" event. With no listener that event is thrown as an uncaught exception.
 * The next query on the connection fails in the normal way, so logging is enough.
 * Closing the connection ourselves also raises the event; that one is expected.
 *
 * Both waits have a limit. A database that has stopped answering then fails the
 * request with an error that is logged, instead of holding it until Cloudflare ends it.
 */
async function open(connectionString: string): Promise<{ db: Db; close: () => Promise<void> }> {
  const client = new pg.Client({
    connectionString,
    connectionTimeoutMillis: CONNECT_TIMEOUT,
    query_timeout: QUERY_TIMEOUT,
  });
  let closing = false;
  client.on("error", (err) => {
    if (!closing) log.warn("db.connection_error", describeError(err));
  });
  const close = async () => {
    closing = true;
    await client.end().catch(() => undefined);
  };
  try {
    await client.connect();
  } catch (err) {
    await close();
    throw err;
  }
  return { db: createDb(client), close };
}

/**
 * Gives each request one database connection, opened on first use and closed when
 * the response is done. Hyperdrive keeps the real connections pooled, so this is cheap.
 */
export const dbMiddleware = createMiddleware<AppEnv>(async (c, next) => {
  let connection: ReturnType<typeof open> | undefined;

  c.set("db", async () => {
    connection ??= open(c.env.HYPERDRIVE.connectionString);
    return (await connection).db;
  });

  try {
    await next();
  } finally {
    // If opening failed there is nothing to close; the request has already seen that error.
    const opened = await connection?.catch(() => undefined);
    await opened?.close();
  }
});

/** For work outside a request, such as scheduled jobs. */
export async function withDb<T>(connectionString: string, fn: (db: Db) => Promise<T>): Promise<T> {
  const { db, close } = await open(connectionString);
  try {
    return await fn(db);
  } finally {
    await close();
  }
}
