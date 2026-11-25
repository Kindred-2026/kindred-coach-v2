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

/** A safe description of a thrown value: its type and message, without stack or payload. */
export function describeError(err: unknown): { errorName: string; errorMessage: string } {
  if (err instanceof Error) return { errorName: err.name, errorMessage: err.message.slice(0, 300) };
  return { errorName: "NonError", errorMessage: String(err).slice(0, 300) };
}
