import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../env.ts";
import { errorResponse } from "../errors.ts";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Cross-site request forgery defence. The session is a cookie, so the browser attaches
 * it to requests other sites trigger. Any request that changes something must therefore
 * prove it came from this app's own pages: browsers set `Origin` (and `Sec-Fetch-Site`)
 * themselves and page scripts cannot forge them.
 *
 * `exempt` lists paths called by servers rather than browsers; they authenticate
 * another way (a signed token in the body).
 */
export function sameOriginOnly(exempt: readonly string[] = []) {
  return createMiddleware<AppEnv>(async (c, next) => {
    if (SAFE_METHODS.has(c.req.method) || exempt.includes(c.req.path)) return next();

    const origin = c.req.header("origin");
    const fetchSite = c.req.header("sec-fetch-site");
    const ownOrigin = new URL(c.req.url).origin;
    const allowed = new Set([ownOrigin, new URL(c.env.APP_BASE_URL).origin]);

    if (!origin || !allowed.has(origin) || (fetchSite && fetchSite !== "same-origin")) {
      return errorResponse(c, 403, "cross_site_request", "This request was blocked.");
    }
    return next();
  });
}
