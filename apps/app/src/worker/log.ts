type Fields = Record<string, string | number | boolean | null | undefined>;

/**
 * Structured logs. Pass identifiers and codes only: never message text, emails,
 * health data or anything else a user typed. Worker logs are stored outside Canada.
 */
function write(level: "info" | "warn" | "error", event: string, fields: Fields = {}): void {
  // biome-ignore lint/suspicious/noConsole: this is the one place that writes logs
  console[level](JSON.stringify({ level, event, ...fields }));
}

export const log = {
  info: (event: string, fields?: Fields) => write("info", event, fields),
  warn: (event: string, fields?: Fields) => write("warn", event, fields),
  error: (event: string, fields?: Fields) => write("error", event, fields),
};

/**
 * A failed database query, anywhere in an error's chain of causes. Both the database
 * driver and the query builder put the values of the failed query into their error
 * messages, and those values are what people typed.
 */
function databaseFailure(err: unknown): { code: string } | null {
  for (let link = err, depth = 0; link instanceof Error && depth < 5; depth++) {
    const fields = link as Error & { code?: unknown; severity?: unknown };
    if ("query" in link && "params" in link) {
      const cause = databaseFailure(link.cause);
      return cause ?? { code: "unknown" };
    }
    if (typeof fields.severity === "string" && typeof fields.code === "string") {
      return { code: fields.code };
    }
    link = link.cause;
  }
  return null;
}

/**
 * A safe description of a thrown value: its type and message, without stack or payload.
 * For a database failure only the standard error code is kept, never the message.
 */
export function describeError(err: unknown): {
  errorName: string;
  errorMessage: string;
  errorCode?: string;
} {
  const database = databaseFailure(err);
  if (database) {
    return {
      errorName: "DatabaseError",
      errorMessage: "A database query failed",
      errorCode: database.code,
    };
  }
  if (err instanceof Error) return { errorName: err.name, errorMessage: err.message.slice(0, 300) };
  return { errorName: "NonError", errorMessage: String(err).slice(0, 300) };
}
