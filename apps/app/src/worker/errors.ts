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
    path: c.req.path,
    ...describeError(err),
  });
}
