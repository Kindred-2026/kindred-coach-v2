import { createMiddleware } from "hono/factory";
import { isOnboarded } from "../../shared/legal.ts";
import type { AppEnv } from "../env.ts";
import { errorResponse } from "../errors.ts";

/**
 * For every route that collects or shows anything beyond the bare account: the person
 * must have confirmed their age and agreed to the current terms. Use after `requireUser`.
 *
 * Only reading the profile, agreeing, exporting and deleting stay open without it, and
 * the stop link in a reminder email, which needs no sign-in.
 */
export const requireOnboarded = createMiddleware<AppEnv>(async (c, next) => {
  if (!isOnboarded(c.var.user)) {
    return errorResponse(
      c,
      403,
      "agreement_required",
      "Please review and agree to the terms to continue.",
    );
  }
  await next();
});
