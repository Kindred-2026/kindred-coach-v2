import type { CookieHandler, CookieSerializeOptions } from "@auth0/auth0-server-js";
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { AppEnv } from "../env.ts";

type Ctx = Context<AppEnv>;

export function isHttps(baseUrl: string): boolean {
  return baseUrl.startsWith("https://");
}

/**
 * Cookie names. On HTTPS they carry the `__Host-` prefix, which makes browsers refuse
 * the cookie unless it is Secure, has Path=/ and no Domain, so a sibling subdomain
 * cannot plant or overwrite it. Plain names are only for http://localhost.
 */
export function cookieNames(baseUrl: string): { session: string; transaction: string } {
  const prefix = isHttps(baseUrl) ? "__Host-" : "";
  return { session: `${prefix}kc_session`, transaction: `${prefix}kc_auth_tx` };
}

function requireContext(c: Ctx | undefined): Ctx {
  if (!c) throw new Error("Auth cookie access needs the request context");
  return c;
}

/** Every auth cookie is HttpOnly, SameSite=Lax, Path=/ and Secure whenever the app is on HTTPS. */
function attributes(c: Ctx, options: CookieSerializeOptions | undefined) {
  return {
    httpOnly: true,
    secure: isHttps(c.env.APP_BASE_URL),
    sameSite: "Lax",
    path: "/",
    ...(options?.maxAge === undefined ? {} : { maxAge: options.maxAge }),
  } as const;
}

/** Lets the Auth0 SDK read and write cookies on a Hono request. */
export const cookieHandler: CookieHandler<Ctx> = {
  setCookie(name, value, options, c) {
    const ctx = requireContext(c);
    setCookie(ctx, name, value, attributes(ctx, options));
  },
  getCookie(name, c) {
    return getCookie(requireContext(c), name);
  },
  getCookies(c) {
    return getCookie(requireContext(c));
  },
  deleteCookie(name, c) {
    const ctx = requireContext(c);
    setCookie(ctx, name, "", { ...attributes(ctx, undefined), maxAge: 0 });
  },
};
