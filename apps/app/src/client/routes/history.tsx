import { useInfiniteQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { MENTAL_LOAD_LABELS, MOOD_LABELS, type PastDay } from "../../shared/checkins.ts";
import { fetchHistory } from "../api.ts";
import { AlwaysThere } from "../components/crisis-support.tsx";
import { Loading, LoadProblem, quietButton } from "../components/entry.tsx";
import { historyKey, longDay, useNow } from "../days.ts";

/**
 * Every earlier day on which anything was recorded, newest first, with everything
 * written on it. Each opens as its own page, where it can be changed while it is
 * recent and deleted at any time.
 */
export function History() {
  const { today } = useNow();
  const history = useInfiniteQuery({
    queryKey: [...historyKey, today],
    queryFn: ({ pageParam }) => fetchHistory(pageParam),
    initialPageParam: today,
    getNextPageParam: (last) => last.nextBefore ?? undefined,
  });
  const days = history.data?.pages.flatMap((page) => page.days) ?? [];

  return (
    <div className="mx-auto max-w-xl">
      <Link to="/" className="text-sm text-stone-600 underline dark:text-stone-400">
        Back to Today
      </Link>
      <h1 className="mt-3 text-2xl font-semibold">Earlier days</h1>

      <div className="mt-6">
        {history.isPending ? (
          <Loading />
        ) : history.data === undefined ? (
          <LoadProblem
            what="your earlier days"
            error={history.error}
            onRetry={() => void history.refetch()}
          />
        ) : days.length === 0 ? (
          <p className="text-stone-600 dark:text-stone-400">Nothing was recorded before today.</p>
        ) : (
          <>
            <ul className="space-y-4">
              {days.map((day) => (
                <li key={day.day}>
                  <Past day={day} today={today} />
                </li>
              ))}
            </ul>
            {history.hasNextPage && (
              <button
                type="button"
                className={`${quietButton} mt-6`}
                disabled={history.isFetchingNextPage}
                onClick={() => void history.fetchNextPage()}
              >
                {history.isFetchingNextPage ? "Loading…" : "Show earlier days"}
              </button>
            )}
            {/* A page that failed to arrive is said to have failed, not shown as the end. */}
            {history.isFetchNextPageError && (
              <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-400">
                We couldn't load more days. Check your connection and try again.
              </p>
            )}
          </>
        )}
      </div>
      <div className="mt-8">
        <AlwaysThere on="check-ins" />
      </div>
    </div>
  );
}

function Part({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-sm font-medium text-stone-600 dark:text-stone-400">{label}</dt>
      <dd className="whitespace-pre-wrap break-words">{children}</dd>
    </div>
  );
}

function Past({ day, today }: { day: PastDay; today: string }) {
  const { morning, evening, gratitude, habitsDone } = day;
  return (
    <article className="rounded-lg border border-stone-200 p-4 dark:border-stone-800">
      <h2 className="font-semibold">
        <Link to={`/day/${day.day}`} className="underline">
          {longDay(day.day, today)}
        </Link>
      </h2>
      <dl className="mt-2 space-y-2 text-sm">
        {morning !== null && (
          <>
            {morning.mentalLoad !== null && (
              <Part label="Mind in the morning">{MENTAL_LOAD_LABELS[morning.mentalLoad]}</Part>
            )}
            {morning.goals.length > 0 && (
              <Part label="Small things to do">{morning.goals.join("\n")}</Part>
            )}
            {morning.note !== null && <Part label="Morning note">{morning.note}</Part>}
          </>
        )}
        {habitsDone.length > 0 && <Part label="Habits done">{habitsDone.join("\n")}</Part>}
        {gratitude !== null && <Part label="Grateful for">{gratitude.content}</Part>}
        {evening !== null && (
          <>
            {evening.mood !== null && (
              <Part label="How the day was">{MOOD_LABELS[evening.mood]}</Part>
            )}
            {evening.wentWell !== null && <Part label="What went well">{evening.wentWell}</Part>}
            {evening.wasHard !== null && <Part label="What was hard">{evening.wasHard}</Part>}
            {evening.intention !== null && (
              <Part label="Intention for the next day">{evening.intention}</Part>
            )}
          </>
        )}
      </dl>
    </article>
  );
}
