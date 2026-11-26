import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { type DayRecord, MENTAL_LOAD_LABELS, MOOD_LABELS } from "../../shared/checkins.ts";
import { addDays, isDay } from "../../shared/day.ts";
import { type NextStep, nextStep } from "../../shared/today.ts";
import { setHabitDone } from "../api.ts";
import { AlwaysThere } from "../components/crisis-support.tsx";
import {
  dangerButton,
  Lines,
  Loading,
  LoadProblem,
  mainButton,
  quietButton,
  SaveProblem,
} from "../components/entry.tsx";
import { Patterns } from "../components/patterns.tsx";
import { dayKey, longDay, refreshCheckIns, shortDay, useDay, useNow } from "../days.ts";
import { NotFound } from "./not-found.tsx";

const link = "text-sm underline";

/**
 * The home page: what today holds so far, the one thing to do next, and the last few
 * days. Today is the date on this device, and the page follows the clock: left open
 * overnight, it is the new day's page in the morning.
 */
export function Today() {
  const { today, hour } = useNow();
  const record = useDay(today);

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold">Today</h1>
        <p className="mt-1 text-stone-600 dark:text-stone-400">{longDay(today, today)}</p>
      </div>

      {record.isPending ? (
        <Loading />
      ) : record.data === undefined ? (
        // Never shown as an empty day: that would say nothing has been done.
        <LoadProblem what="today" error={record.error} onRetry={() => void record.refetch()} />
      ) : (
        <>
          <Next
            step={nextStep({
              hour,
              morningDone: record.data.morning !== null,
              eveningDone: record.data.evening !== null,
              gratitudeDone: record.data.gratitude !== null,
              habitsLeft: record.data.habits.filter((habit) => !habit.done).length,
              yesterdayEveningDone: record.data.previous.eveningDone,
            })}
            today={today}
          />
          <Sections record={record.data} />
        </>
      )}

      <Patterns today={today} />

      <p>
        <Link to="/history" className={link}>
          Earlier days
        </Link>
      </p>
      <AlwaysThere on="check-ins" />
    </div>
  );
}

/** Any one day, opened from the list of earlier days. */
export function Day() {
  const { day = "" } = useParams();
  const { today } = useNow();
  const record = useDay(isDay(day) ? day : today);
  if (!isDay(day)) return <NotFound />;

  const next = addDays(day, 1);
  return (
    <div className="space-y-8">
      <div>
        <Link to="/history" className={`${link} text-stone-600 dark:text-stone-400`}>
          Earlier days
        </Link>
        <h1 className="mt-3 text-2xl font-semibold">{longDay(day, today)}</h1>
        <nav aria-label="Other days" className="mt-2 flex gap-4">
          <Link to={`/day/${addDays(day, -1)}`} className={link}>
            The day before
          </Link>
          {next < today && (
            <Link to={`/day/${next}`} className={link}>
              The day after
            </Link>
          )}
          {day !== today && (
            <Link to="/" className={link}>
              Today
            </Link>
          )}
        </nav>
      </div>

      {record.isPending ? (
        <Loading />
      ) : record.data === undefined ? (
        <LoadProblem
          what={shortDay(day)}
          error={record.error}
          onRetry={() => void record.refetch()}
        />
      ) : (
        <>
          {!record.data.canChange && (
            <p className="rounded-lg bg-stone-100 p-3 text-sm dark:bg-stone-900">
              {day > today
                ? "This day hasn't started yet."
                : "This day can no longer be filled in or changed. What is in it can still be read, and deleted."}
            </p>
          )}
          <Sections record={record.data} />
        </>
      )}
      <AlwaysThere on="check-ins" />
    </div>
  );
}

const STEPS: Record<
  Exclude<NextStep["kind"], "habits" | "nothing">,
  { title: string; text: string; action: string | null }
> = {
  close_yesterday: {
    title: "Close out yesterday",
    text: "Still up? Yesterday's reflection is open whenever you're ready.",
    action: "Reflect on yesterday",
  },
  morning: {
    title: "Begin your day",
    text: "Take a quiet moment to check in before the noise begins.",
    action: "Start your morning check-in",
  },
  evening: {
    title: "Close the day",
    text: "Reflect on what worked and what tomorrow needs.",
    action: "Start your evening reflection",
  },
  gratitude: {
    title: "Notice something good",
    text: "A line or two about what you're thankful for today.",
    action: "Write today's gratitude",
  },
  night: {
    title: "Nothing to do right now",
    text: "The new day's check-in will be here in the morning.",
    action: null,
  },
};

/** The one thing suggested next. Never more than one, and never a score. */
function Next({ step, today }: { step: NextStep; today: string }) {
  const to: Partial<Record<NextStep["kind"], string>> = {
    close_yesterday: `/day/${addDays(today, -1)}/evening`,
    morning: `/day/${today}/morning`,
    evening: `/day/${today}/evening`,
    gratitude: `/day/${today}/gratitude`,
  };
  const shown =
    step.kind === "habits"
      ? {
          title: "Tend a small habit",
          text:
            step.left === 1
              ? "One habit is still to do today."
              : `${step.left} habits are still to do today.`,
          action: null,
        }
      : step.kind === "nothing"
        ? {
            title: "Nothing pressing right now",
            text: step.eveningLater
              ? "Your evening reflection will be here later today."
              : "You've done what there was to do today.",
            action: null,
          }
        : STEPS[step.kind];
  const target = to[step.kind];

  return (
    <section
      aria-label="Next step"
      className="rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900"
    >
      <p className="text-sm text-stone-600 dark:text-stone-400">Next gentle step</p>
      <h2 className="mt-1 text-lg font-semibold">{shown.title}</h2>
      <p className="mt-1 text-stone-700 dark:text-stone-300">{shown.text}</p>
      {shown.action !== null && target !== undefined && (
        <Link to={target} className={`${mainButton} mt-3 inline-block`}>
          {shown.action}
        </Link>
      )}
      {step.kind === "habits" && (
        <a href="#habits" className={`${mainButton} mt-3 inline-block`}>
          See today's habits
        </a>
      )}
      {/* After midnight this page is already the new day's. Yesterday is one step away. */}
      {(step.kind === "close_yesterday" || step.kind === "night") && (
        <p className="mt-3">
          <Link to={`/day/${addDays(today, -1)}`} className={link}>
            Open all of yesterday
          </Link>
        </p>
      )}
    </section>
  );
}

/** What one day holds: the morning, the habits, gratitude and the evening. */
function Sections({ record }: { record: DayRecord }) {
  const { day, morning, evening, gratitude, canChange } = record;
  const open = (kind: string, exists: boolean) =>
    exists || canChange ? (
      <Link to={`/day/${day}/${kind}`} className={link}>
        {!exists ? "Start" : canChange ? "Change" : "Open"}
      </Link>
    ) : null;

  return (
    <div className="space-y-3">
      <Section title="Morning check-in" action={open("morning", morning !== null)}>
        {morning === null ? (
          <Nothing />
        ) : (
          <>
            {morning.mentalLoad !== null && <p>{MENTAL_LOAD_LABELS[morning.mentalLoad]}</p>}
            {morning.goals.length > 0 && <Lines lines={morning.goals} />}
            {morning.mentalLoad === null && morning.goals.length === 0 && (
              <p>A note was written.</p>
            )}
          </>
        )}
      </Section>

      <Section
        id="habits"
        title="Habits"
        action={
          <Link to="/habits" className={link}>
            {record.habits.length === 0 && canChange ? "Add a habit" : "Manage"}
          </Link>
        }
      >
        <HabitTicks record={record} />
      </Section>

      <Section title="Gratitude" action={open("gratitude", gratitude !== null)}>
        {gratitude === null ? (
          <Nothing />
        ) : (
          <p className="line-clamp-3 whitespace-pre-wrap break-words">{gratitude.content}</p>
        )}
      </Section>

      <Section title="Evening reflection" action={open("evening", evening !== null)}>
        {evening === null ? (
          <Nothing />
        ) : (
          <p>{evening.mood === null ? "A reflection was written." : MOOD_LABELS[evening.mood]}</p>
        )}
      </Section>
    </div>
  );
}

const Nothing = () => <p className="text-stone-500">Not yet</p>;

function Section(props: { id?: string; title: string; action: ReactNode; children: ReactNode }) {
  return (
    <section
      id={props.id}
      className="scroll-mt-4 rounded-lg border border-stone-200 p-4 dark:border-stone-800"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-semibold">{props.title}</h2>
        {props.action}
      </div>
      <div className="mt-1.5 space-y-1 text-sm text-stone-700 dark:text-stone-300">
        {props.children}
      </div>
    </section>
  );
}

/** The day's habits, each ticked and unticked where it stands. */
function HabitTicks({ record }: { record: DayRecord }) {
  const queryClient = useQueryClient();
  const key = dayKey(record.day);
  const [failure, setFailure] = useState<unknown>(null);
  // The habits with a change on its way to the server. A second tap on one of them is
  // ignored until the first is settled: two changes to one habit could otherwise arrive
  // in either order, or one could fail and be put back over the other.
  const inFlight = useRef(new Set<string>());
  const change = (id: string, done: boolean) => {
    if (inFlight.current.has(id)) return;
    inFlight.current.add(id);
    tick.mutate({ id, done });
  };
  // On a day that can no longer be changed: the tick someone has asked to take away.
  const [removing, setRemoving] = useState<string | null>(null);
  const show = (id: string, done: boolean) =>
    queryClient.setQueryData<DayRecord>(
      key,
      (old) =>
        old && {
          ...old,
          habits: old.habits.map((habit) => (habit.id === id ? { ...habit, done } : habit)),
        },
    );
  const tick = useMutation({
    mutationFn: (change: { id: string; done: boolean }) =>
      setHabitDone(record.day, change.id, change.done),
    // Shown at once, and put back if the server says no.
    onMutate: async (change) => {
      setFailure(null);
      await queryClient.cancelQueries({ queryKey: key });
      show(change.id, change.done);
    },
    // Only this habit is put back. Another tick may be on its way at the same moment,
    // and restoring a copy of the whole day would undo that one too.
    onError: (error, change) => {
      show(change.id, !change.done);
      setFailure(error);
    },
    onSettled: (_data, _error, change) => {
      inFlight.current.delete(change.id);
      return refreshCheckIns(queryClient);
    },
  });

  if (record.habits.length === 0) {
    return (
      <p className="text-stone-500">
        {record.canChange ? "No habits yet." : "No habits were being kept."}
      </p>
    );
  }

  return (
    <>
      <ul className="space-y-1">
        {record.habits.map((habit) => (
          <li key={habit.id}>
            <label className="flex min-h-9 cursor-pointer items-center gap-3">
              <input
                type="checkbox"
                className="size-5 accent-brand"
                checked={habit.done}
                disabled={!record.canChange}
                onChange={(event) => change(habit.id, event.target.checked)}
              />
              <span className="break-words">{habit.name}</span>
            </label>
            {/* A day too far back to change: a tick cannot be added, but one can be taken away. */}
            {!record.canChange &&
              habit.done &&
              (removing === habit.id ? (
                <div className="mb-2 ml-8 flex flex-wrap items-center gap-2">
                  <span>Remove this tick for good?</span>
                  <button
                    type="button"
                    className={dangerButton}
                    onClick={() => {
                      setRemoving(null);
                      change(habit.id, false);
                    }}
                  >
                    Remove
                  </button>
                  <button type="button" className={quietButton} onClick={() => setRemoving(null)}>
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="mb-2 ml-8 text-stone-600 underline dark:text-stone-400"
                  onClick={() => setRemoving(habit.id)}
                >
                  Remove this tick
                </button>
              ))}
          </li>
        ))}
      </ul>
      {failure !== null && (
        <div className="mt-2">
          <SaveProblem error={failure} />
        </div>
      )}
    </>
  );
}
