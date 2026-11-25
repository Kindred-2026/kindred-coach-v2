import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../env.ts";

/** Gives every request an id that appears in its logs and in error responses. */
export const requestContext = createMiddleware<AppEnv>(async (c, next) => {
  const requestId = c.req.header("cf-ray") ?? crypto.randomUUID();
  c.set("requestId", requestId);
  await next();
  c.header("X-Request-Id", requestId);
  // Nothing the Worker returns may be stored by a browser or a shared cache.
  c.header("Cache-Control", "no-store");
});
