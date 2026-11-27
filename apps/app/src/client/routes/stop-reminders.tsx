import { useMutation } from "@tanstack/react-query";
import { useRef } from "react";
import { Link, useSearchParams } from "react-router";
import { STOP_TOKEN } from "../../shared/reminders.ts";
import { ApiError, stopReminderEmails } from "../api.ts";
import { mainButton } from "../components/entry.tsx";

/*
 * Where the "stop these emails" link in a reminder lands. Reachable without signing
 * in: whoever holds the link can switch email reminders off, and nothing else.
 *
 * Opening the page changes nothing. Mail programs and link checkers visit every link in
 * a message, and a visit must not be taken for a person's choice. The page asks, and
 * acts only when the button is pressed.
 */

export function StopReminders() {
  const [params] = useSearchParams();
  const token = params.get("t") ?? "";
  // One press, one request, however fast the button is tapped: a second tap can land
  // before the page has drawn the button as busy.
  const asking = useRef(false);
  const stop = useMutation({
    mutationFn: stopReminderEmails,
    onSettled: () => {
      asking.current = false;
    },
  });
  const notOurs =
    !STOP_TOKEN.test(token) || (stop.error instanceof ApiError && stop.error.status === 404);

  return (
    <main className="mx-auto max-w-xl px-4 py-10">
      <Link to="/" className="flex items-center gap-2 font-semibold">
        <img src="/icon.svg" alt="" className="size-7" />
        Kindred Coach
      </Link>
      <div className="mt-8">
        {stop.isSuccess ? (
          <div role="status">
            {/* The button that was pressed is gone. Focus moves here, so a keyboard is
                not left nowhere and a screen reader reads the result. */}
            <h1
              tabIndex={-1}
              ref={(heading) => heading?.focus()}
              className="text-2xl font-semibold outline-none"
            >
              Email reminders are off.
            </h1>
            <p className="mt-2 text-stone-600 dark:text-stone-400">
              To switch them back on, sign in and open Reminders, on the Account page.
            </p>
            <p className="mt-4">
              <Link to="/reminders" className="text-brand underline">
                Open Reminders
              </Link>
            </p>
          </div>
        ) : notOurs ? (
          <div role="alert">
            <h1 className="text-2xl font-semibold">This link is not one of ours</h1>
            <p className="mt-2 text-stone-600 dark:text-stone-400">
              It may have been cut short on the way here. Nothing has been changed. To stop reminder
              emails, sign in and switch them off in Reminders, on the Account page.
            </p>
            <p className="mt-4">
              <Link to="/reminders" className="text-brand underline">
                Sign in and open Reminders
              </Link>
            </p>
          </div>
        ) : (
          <>
            <h1 className="text-2xl font-semibold">Stop reminder emails?</h1>
            <p className="mt-2 text-stone-600 dark:text-stone-400">
              Kindred Coach will stop sending reminder emails to the address this link was sent to.
              Nothing else changes.
            </p>
            {stop.isError && (
              <p role="alert" className="mt-4 text-sm text-red-700 dark:text-red-400">
                That did not work, so nothing has changed. Check your connection and try again.
              </p>
            )}
            <button
              type="button"
              className={`${mainButton} mt-6`}
              disabled={stop.isPending}
              onClick={() => {
                if (asking.current) return;
                asking.current = true;
                stop.mutate(token);
              }}
            >
              {stop.isPending ? "Stopping…" : stop.isError ? "Try again" : "Stop reminder emails"}
            </button>
          </>
        )}
      </div>
    </main>
  );
}
