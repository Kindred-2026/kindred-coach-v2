import { type ReactNode, useState } from "react";
import { Link } from "react-router";
import {
  MENTAL_LOAD_LABELS,
  MENTAL_LOAD_WORDS,
  MENTAL_LOADS,
  MOOD_LABELS,
  MOODS,
  PROGRESS_RANGES,
  type Progress,
  type ProgressDay,
  type ProgressRange,
} from "../../shared/checkins.ts";
import { countDays, monthDay, shortDay, useProgress, weekday } from "../days.ts";
import { Loading, LoadProblem } from "./entry.tsx";

/*
 * The last week or month, drawn. Three small charts, each plotting one thing against
 * the same days, so nothing shares an axis with something measured differently.
 *
 * - An answer chosen from a list is a dot on the rung with that answer's name. It is
 *   never turned into a number, and days without an answer are left empty: no line
 *   joins the dots across them.
 * - A day with no habits to do is empty; a day with habits and none done has a stub.
 * - Pointing at a day (or tapping it) reads it out above the chart. Everything the
 *   charts show is also in the table under them, which is how a keyboard or a screen
 *   reader gets at it.
 */

const RANGE_NAMES: Record<ProgressRange, string> = { 7: "Week", 30: "Month" };

export function Patterns({ today }: { today: string }) {
  const [range, setRange] = useState<ProgressRange>(7);
  const progress = useProgress(today, range);

  return (
    <section aria-labelledby="patterns-heading">
      <div className="flex items-center justify-between gap-2">
        <h2 id="patterns-heading" className="text-lg font-semibold">
          Recent patterns
        </h2>
        <fieldset className="flex rounded-lg border border-stone-300 p-0.5 text-sm dark:border-stone-700">
          <legend className="sr-only">How far back</legend>
          {PROGRESS_RANGES.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={range === option}
              onClick={() => setRange(option)}
              className="rounded-md px-3 py-1 aria-pressed:bg-stone-200 dark:aria-pressed:bg-stone-800"
            >
              {RANGE_NAMES[option]}
            </button>
          ))}
        </fieldset>
      </div>
      <div className="mt-4">
        {progress.isPending ? (
          <Loading />
        ) : progress.data === undefined ? (
          <LoadProblem
            what="your recent days"
            error={progress.error}
            onRetry={() => void progress.refetch()}
          />
        ) : (
          <Drawn progress={progress.data} />
        )}
      </div>
    </section>
  );
}

function Drawn({ progress }: { progress: Progress }) {
  const { days, checkIns } = progress;
  const checkedIn = days.filter((day) => day.checkedIn).length;
  const anything = days.some(
    (day) => day.checkedIn || day.gratitude || day.habitsDone > 0 || day.habitsKept > 0,
  );

  return (
    <div className="space-y-6">
      <dl className="grid grid-cols-2 gap-3">
        <Tile
          label="Check-in streak"
          value={checkIns.current > 0 ? countDays(checkIns.current) : "Not yet"}
          note={
            checkIns.current > 0
              ? `Longest: ${countDays(checkIns.longest)}`
              : checkIns.longest > 0
                ? `Start a new one today. Longest: ${countDays(checkIns.longest)}`
                : "A morning check-in or an evening reflection starts one."
          }
        />
        <Tile
          label="Days checked in"
          value={`${checkedIn} of ${days.length}`}
          note={`In the last ${days.length} days, today included.`}
        />
      </dl>

      {anything ? (
        <>
          <Ladder
            title="How clear your mind was"
            days={days}
            rungs={MENTAL_LOADS}
            words={MENTAL_LOAD_WORDS}
            answerOf={(day) => day.mentalLoad}
          />
          <Ladder
            title="How the day was"
            days={days}
            rungs={MOODS}
            words={MOOD_LABELS}
            answerOf={(day) => day.mood}
          />
          <HabitColumns days={days} />
          <AsTable days={days} />
        </>
      ) : (
        <p className="text-sm text-stone-600 dark:text-stone-400">
          Check in for a few days and the patterns will start to show here.
        </p>
      )}
    </div>
  );
}

function Tile({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="card p-4">
      <dt className="text-sm text-stone-600 dark:text-stone-400">{label}</dt>
      <dd>
        <p className="font-display text-3xl font-semibold text-brand-strong dark:text-brand-soft">
          {value}
        </p>
        <p className="text-xs text-stone-600 dark:text-stone-400">{note}</p>
      </dd>
    </div>
  );
}

/**
 * The frame every chart here shares: names down the left, one column per day, the day
 * labels underneath, and a line above that reads out the day being pointed at.
 */
function Chart(props: {
  title: string;
  days: ProgressDay[];
  /** Row heights, as CSS. */
  rows: string;
  /** What to say when no day is being pointed at. */
  summary: string;
  read: (day: ProgressDay) => string;
  gutter: ReactNode;
  /** Drawn behind the columns, across all of them. */
  behind?: ReactNode;
  mark: (day: ProgressDay) => ReactNode;
}) {
  const { days } = props;
  const [active, setActive] = useState<string | null>(null);
  const pointed = days.find((day) => day.day === active);
  const first = days[0];
  const last = days.at(-1);
  const labelRow = "auto";

  return (
    <figure>
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
        <span className="font-medium">{props.title}</span>
        <span className="text-stone-600 dark:text-stone-400">
          {pointed ? `${shortDay(pointed.day)}: ${props.read(pointed)}` : props.summary}
        </span>
      </figcaption>
      {/* Not announced: the table below carries the same days for a screen reader. */}
      <div
        aria-hidden="true"
        className="mt-2 grid"
        style={{
          gridTemplateColumns: `max-content repeat(${days.length}, minmax(0, 1fr))`,
          gridTemplateRows: `${props.rows} ${labelRow}`,
        }}
        // A finger cannot hover: after a tap the day stays read out until another is tapped.
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse") setActive(null);
        }}
      >
        {props.gutter}
        {props.behind}
        {days.map((day, index) => (
          <div
            key={day.day}
            className={`relative flex items-end justify-center ${
              active === day.day ? "bg-stone-200/70 dark:bg-stone-800/70" : ""
            }`}
            style={{ gridColumn: index + 2, gridRow: "1 / -2" }}
            onPointerEnter={() => setActive(day.day)}
            onPointerDown={() => setActive(day.day)}
          >
            {props.mark(day)}
          </div>
        ))}
        {days.length <= 7
          ? days.map((day, index) => (
              <div
                key={day.day}
                className="pt-1 text-center text-xs text-stone-600 dark:text-stone-400"
                style={{ gridColumn: index + 2, gridRow: -2 }}
              >
                {weekday(day.day)}
              </div>
            ))
          : first &&
            last && (
              <div
                className="flex justify-between pt-1 text-xs text-stone-600 dark:text-stone-400"
                style={{ gridColumn: "2 / -1", gridRow: -2 }}
              >
                <span>{monthDay(first.day)}</span>
                <span>{monthDay(last.day)}</span>
              </div>
            )}
      </div>
    </figure>
  );
}

const gutterText = "pr-3 text-xs text-stone-600 dark:text-stone-400";
const hairline = "border-t border-stone-200 dark:border-stone-800";
const RUNG = "1.375rem";

/** One dot per day, on the rung named for the answer given that day. */
function Ladder<T extends string>(props: {
  title: string;
  days: ProgressDay[];
  /** Top rung first. */
  rungs: readonly T[];
  words: Record<T, string>;
  answerOf: (day: ProgressDay) => T | null;
}) {
  const { days, rungs, words, answerOf } = props;
  const answered = days.filter((day) => answerOf(day) !== null).length;

  return (
    <Chart
      title={props.title}
      days={days}
      rows={`repeat(${rungs.length}, ${RUNG})`}
      summary={`Answered on ${answered} of ${days.length} days.`}
      read={(day) => {
        const answer = answerOf(day);
        return answer === null ? "No answer" : words[answer];
      }}
      gutter={rungs.map((rung, row) => (
        <div
          key={rung}
          className={`${gutterText} self-center`}
          style={{ gridColumn: 1, gridRow: row + 1 }}
        >
          {words[rung]}
        </div>
      ))}
      behind={rungs.map((rung, row) => (
        <div
          key={rung}
          className={`${hairline} self-center`}
          style={{ gridColumn: "2 / -1", gridRow: row + 1 }}
        />
      ))}
      mark={(day) => {
        const answer = answerOf(day);
        if (answer === null) return null;
        const rung = rungs.indexOf(answer);
        return (
          <span
            className="absolute left-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-mark ring-2 ring-stone-50 dark:bg-mark-dark dark:ring-stone-950"
            style={{ top: `${((rung + 0.5) / rungs.length) * 100}%` }}
          />
        );
      }}
    />
  );
}

/** One column per day: how much of what there was to do got done. */
function HabitColumns({ days }: { days: ProgressDay[] }) {
  // Today is still open: what has been done today counts, and what has not been done
  // yet is not held against the person. The same rule as each habit's own count.
  const today = days.at(-1);
  const earlier = days.slice(0, -1);
  const doneToday = today?.habitsDone ?? 0;
  const kept = earlier.reduce((sum, day) => sum + day.habitsKept, 0) + doneToday;
  const done = earlier.reduce((sum, day) => sum + day.habitsDone, 0) + doneToday;

  if (days.every((day) => day.habitsKept === 0)) {
    return (
      <p className="text-sm text-stone-600 dark:text-stone-400">
        No habits in these days.{" "}
        <Link to="/habits" className="underline">
          Add a habit
        </Link>
      </p>
    );
  }

  return (
    <Chart
      title="Habits done"
      days={days}
      rows="4.5rem"
      summary={`${done} of ${kept} done over these days.`}
      read={(day) =>
        day.habitsKept === 0 ? "Nothing to do" : `${day.habitsDone} of ${day.habitsKept} done`
      }
      gutter={
        <div
          className={`${gutterText} flex flex-col justify-between`}
          style={{ gridColumn: 1, gridRow: 1 }}
        >
          <span>All</span>
          <span>None</span>
        </div>
      }
      behind={
        <>
          <div className={`${hairline} self-start`} style={{ gridColumn: "2 / -1", gridRow: 1 }} />
          <div className={`${hairline} self-end`} style={{ gridColumn: "2 / -1", gridRow: 1 }} />
        </>
      }
      mark={(day) =>
        day.habitsKept === 0 ? null : (
          <span
            className="w-3/5 max-w-6 rounded-t bg-mark dark:bg-mark-dark"
            style={{ height: `max(2px, ${(day.habitsDone / day.habitsKept) * 100}%)` }}
          />
        )
      }
    />
  );
}

function AsTable({ days }: { days: ProgressDay[] }) {
  const cell = "border-t border-stone-200 px-2 py-1 text-left align-top dark:border-stone-800";
  return (
    <details>
      <summary className="cursor-pointer text-sm text-stone-600 dark:text-stone-400">
        Show these days as a table
      </summary>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr>
              {["Day", "Mind in the morning", "How the day was", "Habits", "Gratitude"].map(
                (heading) => (
                  <th key={heading} scope="col" className="px-2 py-1 text-left font-medium">
                    {heading}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {[...days].reverse().map((day) => (
              <tr key={day.day}>
                <th scope="row" className={`${cell} font-normal whitespace-nowrap`}>
                  {shortDay(day.day)}
                </th>
                <td className={cell}>
                  {day.mentalLoad === null ? "No answer" : MENTAL_LOAD_LABELS[day.mentalLoad]}
                </td>
                <td className={cell}>{day.mood === null ? "No answer" : MOOD_LABELS[day.mood]}</td>
                <td className={cell}>
                  {day.habitsKept === 0
                    ? "Nothing to do"
                    : `${day.habitsDone} of ${day.habitsKept} done`}
                </td>
                <td className={cell}>{day.gratitude ? "Written" : "Not written"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
