import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AppEnv } from "./env.ts";
import { describeError, log } from "./log.ts";

/** The one error shape every API response uses. */
export function errorResponse<S extends ContentfulStatusCode>(
  c: Context,
  status: S,
  code: string,
  message: string,
) {
  return c.json({ error: { code, message } }, status);
}

/**
 * Writes the one log line for a request that failed. Used for every failure, so the
 * line looks the same whatever the request went on to answer.
 */
export function logRequestFailure(c: Context<AppEnv>, err: unknown): void {
  log.error("request.failed", {
    requestId: c.var.requestId,
    method: c.req.method,
    // Without ids or dates: which conversation, which habit or which day's check-in a
    // request was about is nobody's business in the logs.
    path: c.req.path
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f-]{22}/gi, ":id")
      .replace(/\/\d{4}-\d{2}-\d{2}(?=\/|$)/g, "/:day"),
    ...describeError(err),
  });
}
