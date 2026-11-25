import { zValidator } from "@hono/zod-validator";
import { consents, users } from "@kindred/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { CONSENT_KINDS, CONSENT_VERSION, isOnboarded } from "../../shared/legal.ts";
import { isRegionCode, isServedRegion } from "../../shared/regions.ts";
import type { AppEnv } from "../env.ts";
import { errorResponse } from "../errors.ts";
import { log } from "../log.ts";
import { toProfile } from "./me.ts";

// Each statement must be actively confirmed: `true`, not merely present.
const agreement = z.object({
  region: z.string().refine(isRegionCode),
  /** The version of the text the person was shown. */
  version: z.string(),
  adult: z.literal(true),
  terms: z.literal(true),
  healthInformation: z.literal(true),
});

export function consentRoutes(requireUser: MiddlewareHandler<AppEnv>) {
  return new Hono<AppEnv>()
    .use(requireUser)
    .post(
      "/",
      zValidator("json", agreement, (result, c) => {
        if (!result.success) {
          return errorResponse(
            c,
            400,
            "invalid_request",
            "Confirm each statement and choose where you live.",
          );
        }
      }),
      async (c) => {
        const { region, version } = c.req.valid("json");
        const user = c.var.user;

        if (version !== CONSENT_VERSION) {
          return errorResponse(
            c,
            409,
            "stale_version",
            "These terms have changed. Reload the page and read the current version.",
          );
        }
        // Nothing is saved for someone who lives where the service is not offered.
        if (!isServedRegion(region)) {
          return errorResponse(
            c,
            422,
            "region_unavailable",
            "Kindred Coach is not available where you live yet.",
          );
        }
        // A repeated click, or a second tab, must not record the same agreement twice.
        if (isOnboarded(user) && user.region === region) {
          return c.json({ user: toProfile(user) });
        }

        const db = await c.var.db();
        const updated = await db.transaction(async (tx) => {
          await tx.insert(consents).values(
            CONSENT_KINDS.map((kind) => ({
              userId: user.id,
              kind,
              version: CONSENT_VERSION,
              region,
            })),
          );
          const [row] = await tx
            .update(users)
            .set({
              region,
              adultConfirmedAt: sql`coalesce(${users.adultConfirmedAt}, now())`,
              consentVersion: CONSENT_VERSION,
              updatedAt: sql`now()`,
            })
            .where(eq(users.id, user.id))
            .returning();
          if (!row) throw new Error("User disappeared while recording consent");
          return row;
        });
        log.info("consent.given", {
          requestId: c.var.requestId,
          userId: user.id,
          version: CONSENT_VERSION,
        });
        return c.json({ user: toProfile(updated) });
      },
    )
    .delete("/", async (c) => {
      const user = c.var.user;
      const db = await c.var.db();
      const updated = await db.transaction(async (tx) => {
        await tx
          .update(consents)
          .set({ withdrawnAt: sql`now()` })
          .where(and(eq(consents.userId, user.id), isNull(consents.withdrawnAt)));
        const [row] = await tx
          .update(users)
          .set({ consentVersion: null, updatedAt: sql`now()` })
          .where(eq(users.id, user.id))
          .returning();
        if (!row) throw new Error("User disappeared while withdrawing consent");
        return row;
      });
      log.info("consent.withdrawn", { requestId: c.var.requestId, userId: user.id });
      return c.json({ user: toProfile(updated) });
    });
}
