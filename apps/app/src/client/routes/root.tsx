import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { Link, NavLink, Outlet } from "react-router";
import { type Profile, signOut, updateMe } from "../api.ts";
import { AlwaysThere } from "../components/crisis-support.tsx";
import { meQueryKey, useMeQuery } from "../session.ts";
import { SignIn } from "./sign-in.tsx";
import { Welcome } from "./welcome.tsx";

/**
 * Decides what the whole app shows: a loading state, a real error (never dressed up
 * as "nothing here"), the sign-in page, the agreement screen, or the signed-in app.
 */
export function Root() {
  const me = useMeQuery();

  if (me.isPending) {
    return (
      <Centered>
        <p role="status" className="text-stone-500">
          Loading…
        </p>
      </Centered>
    );
  }

  // Only when there is nothing to show. A failed background re-check must not
  // replace a working page with an error screen.
  if (me.data === undefined) {
    return (
      <Centered>
        <div role="alert" className="max-w-sm text-center">
          <h1 className="text-lg font-semibold">We couldn't reach Kindred Coach</h1>
          <p className="mt-2 text-stone-600 dark:text-stone-400">
            Check your connection and try again. Nothing you've saved has been lost.
          </p>
          <button
            type="button"
            onClick={() => me.refetch()}
            className="mt-4 rounded-lg bg-brand px-4 py-2 font-medium text-white hover:bg-brand-strong"
          >
            Try again
          </button>
          <AlwaysThere />
        </div>
      </Centered>
    );
  }

  if (me.data === null) return <SignIn />;

  // Nothing else in the app is reachable until age and agreement are on record.
  if (!me.data.onboarded) return <Welcome profile={me.data} />;

  return <SignedIn profile={me.data} />;
}

function SignedIn({ profile }: { profile: Profile }) {
  useBrowserTimezone(profile);
  const logout = useMutation({ mutationFn: signOut });

  return (
    <div className="mx-auto flex min-h-dvh max-w-3xl flex-col px-4">
      <header className="flex items-center justify-between py-4">
        <Link to="/" className="flex items-center gap-2 font-semibold">
          <img src="/icon.svg" alt="" className="size-7" />
          Kindred Coach
        </Link>
        <nav className="flex flex-wrap items-center justify-end gap-1 text-sm">
          {(
            [
              ["/", "Today"],
              ["/habits", "Habits"],
              ["/coach", "Coach"],
              ["/account", "Account"],
            ] as const
          ).map(([to, name]) => (
            <NavLink
              key={to}
              to={to}
              end
              className="rounded-lg px-3 py-1.5 text-stone-600 hover:bg-stone-200 aria-[current=page]:font-semibold aria-[current=page]:text-stone-900 dark:text-stone-300 dark:hover:bg-stone-800 dark:aria-[current=page]:text-stone-50"
            >
              {name}
            </NavLink>
          ))}
          <button
            type="button"
            onClick={() => logout.mutate()}
            disabled={logout.isPending}
            className="rounded-lg px-3 py-1.5 text-stone-600 hover:bg-stone-200 disabled:opacity-60 dark:text-stone-300 dark:hover:bg-stone-800"
          >
            {logout.isPending ? "Signing out…" : "Sign out"}
          </button>
        </nav>
      </header>
      {logout.isError && (
        <p role="alert" className="mb-2 text-sm text-red-700 dark:text-red-400">
          Couldn't sign you out. Please try again.
        </p>
      )}
      <main className="flex-1 py-6">
        <Outlet context={profile} />
      </main>
    </div>
  );
}

/** Records the browser's time zone the first time someone signs in. */
function useBrowserTimezone(profile: Profile) {
  const queryClient = useQueryClient();
  const needsTimezone = profile.timezone === null;
  useEffect(() => {
    if (!needsTimezone) return;
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!timezone) return;
    let cancelled = false;
    updateMe({ timezone })
      .then((updated) => {
        if (!cancelled) queryClient.setQueryData(meQueryKey, updated);
      })
      // Not worth interrupting anyone over; it is retried on the next visit.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [needsTimezone, queryClient]);
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-dvh items-center justify-center px-4">{children}</div>;
}
