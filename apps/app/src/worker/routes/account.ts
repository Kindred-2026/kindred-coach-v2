import { zValidator } from "@hono/zod-validator";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import {
  isUsername,
  mustKeepSecondStep,
  type SecondStep,
  type SignInSettings,
} from "../../shared/sign-in.ts";
import { deleteAccountData, finishDeletion } from "../account/deletion.ts";
import { buildExport } from "../account/user-data.ts";
import {
  type Auth0Management,
  type Auth0Method,
  createAuth0Management,
  isAuth0Login,
} from "../auth/management.ts";
import type { AppContext, AppEnv } from "../env.ts";
import { errorResponse } from "../errors.ts";
import { describeError, log } from "../log.ts";

interface AccountDeps {
  requireUser: MiddlewareHandler<AppEnv>;
  /** Lets through only someone Auth0 checked again in the last few minutes. */
  requireRecentSignIn: MiddlewareHandler<AppEnv>;
  /** Ends the browser's session and returns where to send it next. */
  signOut: (c: AppContext) => Promise<string>;
  fetch: typeof fetch;
}

/**
 * A person's control over their own data. Open to anyone signed in, including
 * people who have not agreed to the terms or live where the service is not offered:
 * they must still be able to see and remove what is held about them.
 */
export function accountRoutes({
  requireUser,
  requireRecentSignIn,
  signOut,
  fetch: fetchImpl,
}: AccountDeps) {
  return new Hono<AppEnv>()
    .use(requireUser)
    .route("/sign-in", signInRoutes(requireRecentSignIn, createAuth0Management(fetchImpl)))
    .get("/export", async (c) => {
      const data = await buildExport(await c.var.db(), c.var.user);
      log.info("account.exported", { requestId: c.var.requestId, userId: c.var.user.id });
      return c.body(JSON.stringify(data, null, 2), 200, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": 'attachment; filename="kindred-coach-my-data.json"',
      });
    })
    .delete("/", async (c) => {
      const db = await c.var.db();
      const deletion = await deleteAccountData(db, c.var.user);
      const finished = await finishDeletion(db, c.env, fetchImpl, deletion);
      log.info("account.deleted", {
        requestId: c.var.requestId,
        deletionId: deletion.id,
        auth0: finished ? "removed" : "queued",
      });
      return c.json({ redirectTo: await signOut(c) });
    });
}

const SECOND_STEP_KINDS: Record<string, SecondStep["kind"]> = {
  totp: "app",
  "webauthn-roaming": "key",
  email: "email",
};

/** Auth0's list, as the two lists the Account page shows. */
function describeMethods(methods: Auth0Method[], emailConfirmed: boolean) {
  const passkeys = methods
    .filter((m) => m.type === "passkey")
    .map((m) => ({ id: m.id, name: m.name, addedAt: m.createdAt }));
  const secondSteps: SecondStep[] = [];
  for (const m of methods) {
    const kind = SECOND_STEP_KINDS[m.type];
    if (kind) secondSteps.push({ id: m.id, kind, name: m.name, addedAt: m.createdAt });
  }
  // Auth0 offers a code by email to anyone whose address is confirmed, without it
  // being set up or appearing in the list.
  if (emailConfirmed && !secondSteps.some((step) => step.kind === "email")) {
    secondSteps.push({ id: null, kind: "email", name: null, addedAt: null });
  }
  return { passkeys, secondSteps };
}

const NOT_MANAGED_HERE: SignInSettings = {
  managedHere: false,
  username: null,
  passkeys: [],
  secondSteps: [],
};

const newUsername = z.object({ username: z.string().refine(isUsername) });

/**
 * How the signed-in person signs in: a look at it, and the changes they can make.
 * Everything is held by Auth0. Nothing here takes an Auth0 id from the request: each
 * call is about the session's own user, and a method is removed only if it is on that
 * user's own list.
 *
 * Looking is open to anyone signed in. Changing needs a sign-in from the last few
 * minutes (`requireRecentSignIn`); the page sends the person to sign in again and
 * brings them back.
 */
function signInRoutes(requireRecentSignIn: MiddlewareHandler<AppEnv>, auth0: Auth0Management) {
  /** Auth0 could not be asked, or said no. Logged by its code; the person is told to retry. */
  const unavailable = (c: AppContext, err: unknown) => {
    log.warn("account.sign_in_unavailable", { requestId: c.var.requestId, ...describeError(err) });
    return errorResponse(
      c,
      502,
      "sign_in_unavailable",
      "Sign-in settings are not available right now. Please try again.",
    );
  };
  const notHere = (c: AppContext) =>
    errorResponse(c, 409, "not_managed_here", "This login is managed where you sign in.");
  const changed = (c: AppContext, change: string) =>
    log.info("account.sign_in_changed", {
      requestId: c.var.requestId,
      userId: c.var.user.id,
      change,
    });

  return (
    new Hono<AppEnv>()
      .get("/", async (c) => {
        const { auth0Sub: sub, emailVerified } = c.var.user;
        if (!isAuth0Login(sub)) return c.json({ signIn: NOT_MANAGED_HERE });
        try {
          const [login, methods] = await Promise.all([
            auth0.login(c.env, sub),
            auth0.methods(c.env, sub),
          ]);
          const signIn: SignInSettings = {
            managedHere: true,
            username: login.username,
            ...describeMethods(methods, emailVerified),
          };
          return c.json({ signIn });
        } catch (err) {
          return unavailable(c, err);
        }
      })
      .put(
        "/username",
        requireRecentSignIn,
        zValidator("json", newUsername, (result, c) => {
          if (!result.success) {
            return errorResponse(c, 400, "invalid_request", "That username cannot be used.");
          }
        }),
        async (c) => {
          const sub = c.var.user.auth0Sub;
          if (!isAuth0Login(sub)) return notHere(c);
          const { username } = c.req.valid("json");
          try {
            const login = await auth0.login(c.env, sub);
            if (!login.connection) return notHere(c);
            const saved = await auth0.setUsername(c.env, sub, login.connection, username);
            if (!saved) {
              return errorResponse(c, 409, "username_unavailable", "That username cannot be used.");
            }
          } catch (err) {
            return unavailable(c, err);
          }
          changed(c, "username");
          return c.json({ username });
        },
      )
      // Answers with the address of Auth0's own page; the password is typed there, never here.
      .post("/password", requireRecentSignIn, async (c) => {
        const sub = c.var.user.auth0Sub;
        if (!isAuth0Login(sub)) return notHere(c);
        try {
          const redirectTo = await auth0.passwordChangeLink(
            c.env,
            sub,
            `${c.env.APP_BASE_URL}/account`,
          );
          changed(c, "password_link");
          return c.json({ redirectTo });
        } catch (err) {
          return unavailable(c, err);
        }
      })
      // Answers with the address of Auth0's own page for adding an app or a security key.
      .post("/second-step", requireRecentSignIn, async (c) => {
        const sub = c.var.user.auth0Sub;
        if (!isAuth0Login(sub)) return notHere(c);
        try {
          const redirectTo = await auth0.secondStepSetupLink(c.env, sub);
          changed(c, "second_step_link");
          return c.json({ redirectTo });
        } catch (err) {
          return unavailable(c, err);
        }
      })
      .delete("/methods/:id", requireRecentSignIn, async (c) => {
        const { auth0Sub: sub, emailVerified } = c.var.user;
        if (!isAuth0Login(sub)) return notHere(c);
        const id = c.req.param("id");
        try {
          const { passkeys, secondSteps } = describeMethods(
            await auth0.methods(c.env, sub),
            emailVerified,
          );
          const passkey = passkeys.some((p) => p.id === id);
          const secondStep = secondSteps.some((step) => step.id === id);
          // Not on this person's list: not theirs to remove, or already gone.
          if (!passkey && !secondStep) return errorResponse(c, 404, "not_found", "Not found.");
          if (secondStep && mustKeepSecondStep(secondSteps)) {
            return errorResponse(
              c,
              409,
              "keep_two",
              "Add another way to pass the second step before removing this one.",
            );
          }
          await auth0.removeMethod(c.env, sub, id);
          changed(c, passkey ? "passkey_removed" : "second_step_removed");
          return c.body(null, 204);
        } catch (err) {
          return unavailable(c, err);
        }
      })
  );
}
