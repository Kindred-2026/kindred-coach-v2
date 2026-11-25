import { zValidator } from "@hono/zod-validator";
import { type User, users } from "@kindred/db";
import { eq, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { isOnboarded } from "../../shared/legal.ts";
import type { AppEnv } from "../env.ts";
import { errorResponse } from "../errors.ts";
import { requireOnboarded } from "../middleware/require-onboarded.ts";

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const updateMe = z
  .object({
    // A name is one line of ordinary characters: no line breaks or other control characters.
    displayName: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^\P{Cc}*$/u),
    timezone: z.string().max(64).refine(isTimeZone, "Not a known time zone"),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Nothing to update");

/** What the browser is allowed to know about the signed-in user. */
export function toProfile(user: User) {
  return {
    id: user.id,
    email: user.email,
    emailVerified: user.emailVerified,
    displayName: user.displayName,
    timezone: user.timezone,
    region: user.region,
    /** False until they have confirmed their age and agreed to the current terms. */
    onboarded: isOnboarded(user),
  };
}

export function meRoutes(requireUser: MiddlewareHandler<AppEnv>) {
  return new Hono<AppEnv>()
    .use(requireUser)
    .get("/", (c) => c.json({ user: toProfile(c.var.user) }))
    .patch(
      "/",
      requireOnboarded,
      zValidator("json", updateMe, (result, c) => {
        if (!result.success) {
          return errorResponse(c, 400, "invalid_request", "Check the details and try again.");
        }
      }),
      async (c) => {
        const changes = c.req.valid("json");
        const db = await c.var.db();
        const [updated] = await db
          .update(users)
          .set({
            ...(changes.displayName === undefined ? {} : { displayName: changes.displayName }),
            ...(changes.timezone === undefined ? {} : { timezone: changes.timezone }),
            updatedAt: sql`now()`,
          })
          // Always scoped to the session's own user id; never to an id from the request.
          .where(eq(users.id, c.var.user.id))
          .returning();
        if (!updated) return errorResponse(c, 404, "not_found", "Account not found.");
        return c.json({ user: toProfile(updated) });
      },
    );
}
