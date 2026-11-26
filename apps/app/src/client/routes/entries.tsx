import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { Link, Navigate, useParams } from "react-router";
import {
  type DayRecord,
  MAX_ENTRY_CHARS,
  MAX_GOAL_CHARS,
  MENTAL_LOAD_LABELS,
  MENTAL_LOADS,
  type MentalLoad,
  MOOD_LABELS,
  MOODS,
  type Mood,
} from "../../shared/checkins.ts";
import { addDays, DAYS_OPEN_FOR_CHANGES, deviceDay, isDay } from "../../shared/day.ts";
import { deleteEntry, type EntryKind, saveEvening, saveGratitude, saveMorning } from "../api.ts";
import { AlwaysThere } from "../components/crisis-support.tsx";
import {
  Choices,
  dangerButton,
  LineAnswer,
  Lines,
  Loading,
  LoadProblem,
  mainButton,
  overBy,
  quietButton,
  SaveProblem,
  Support,
  TextAnswer,
  useSupport,
} from "../components/entry.tsx";
import { longDay, refreshCheckIns, shortDay, useDayForWriting, useNow } from "../days.ts";
import { forgetKeptDraft, keepDraft, readKeptDraft } from "../kept-draft.ts";
import { useProfile } from "../session.ts";
import { NotFound } from "./not-found.tsx";

/*
 * The three things a person writes for a day: the morning check-in, the evening
 * reflection and gratitude. They differ only in their questions, so one form runs all
 * three and each is described by an `EntrySpec`.
 *
 * What every one of them does:
 * - Nothing is filled in for the person, and no question has to be answered.
 * - Saving again for the same day changes the entry; it can also be deleted.
 * - When what was written has worrying words in it, the helplines are shown beside it
 *   as soon as Save is pressed, whether or not the save then works. They are also
 *   shown for an answer too long to save, and when the form opens on earlier words
 *   of the person's own that match.
 * - A form never opens on a copy of the day loaded earlier by another screen.
 */

/** `T` is the entry as the form holds it: text answers are "" until something is typed. */
interface EntrySpec<T extends object> {
  kind: EntryKind;
  title: string;
  intro: string;
  saveLabel: string;
  empty: T;
  /** What is stored for the day, or null when nothing is. */
  stored: (record: DayRecord) => T | null;
  /** Everything the person typed, for the word patterns. */
  writing: (value: T) => string[];
  /** What the form shows back from another entry: last night's intention, the morning's goals. */
  carried: (record: DayRecord) => (string | null)[];
  tooLong: (value: T) => boolean;
  isEmpty: (value: T) => boolean;
  save: (day: string, value: T) => Promise<unknown>;
  fields: (value: T, change: (next: T) => void, record: DayRecord) => ReactNode;
  /** The entry as plain reading, for a day that can no longer be changed. */
  read: (value: T) => ReactNode;
}

const text = (value: string | null) => value ?? "";
const answer = (value: string) => (value.trim() === "" ? null : value);

function EntryPage<T extends object>({ spec }: { spec: EntrySpec<T> }) {
  const { day = "" } = useParams();
  const { today } = useNow();
  if (!isDay(day)) return <NotFound />;
  // A new day in the address is a new form: nothing typed for one day is carried to another.
  return <Entry key={day} spec={spec} day={day} today={today} />;
}

function Entry<T extends object>(props: { spec: EntrySpec<T>; day: string; today: string }) {
  const { spec, day, today } = props;
  // Read from the server every time a form is opened, never from what another screen
  // loaded earlier. A form opened on an old copy would look empty for an entry written
  // meanwhile on another device, and saving it would replace that entry.
  const record = useDayForWriting(day);
  // Only an answer that arrived after this form was opened will do. Anything older is
  // a copy from before, however recently it was read.
  const [openedAt] = useState(() => Date.now());
  const current =
    record.data !== undefined && record.dataUpdatedAt >= openedAt ? record.data : null;

  return (
    <div className="mx-auto max-w-xl">
      <Link
        to={day === today ? "/" : `/day/${day}`}
        className="text-sm text-stone-600 underline dark:text-stone-400"
      >
        {day === today ? "Back to Today" : `Back to ${shortDay(day)}`}
      </Link>
      <h1 className="mt-3 text-2xl font-semibold">{spec.title}</h1>
      <p className="mt-1 text-stone-600 dark:text-stone-400">
        {longDay(day, today)}. {spec.intro}
      </p>
      <div className="mt-6">
        {current !== null ? (
          <EntryForm spec={spec} day={day} record={current} />
        ) : record.isError ? (
          <LoadProblem what="this day" error={record.error} onRetry={() => void record.refetch()} />
        ) : (
          <Loading />
        )}
      </div>
      <div className="mt-8">
        <AlwaysThere on="check-ins" />
      </div>
    </div>
  );
}

function EntryForm<T extends object>(props: {
  spec: EntrySpec<T>;
  day: string;
  record: DayRecord;
}) {
  const { spec, day, record } = props;
  const queryClient = useQueryClient();
  // Named for the person as well as the entry, so that it can only ever be shown back
  // to whoever wrote it.
  const draftKey = `kindred.entry.${useProfile().id}.${spec.kind}.${day}`;

  // Set once, when the form first appears. Reading the day again in the background
  // must not replace what is being typed.
  const [opened] = useState<T>(() => {
    const kept = readKeptDraft(draftKey);
    if (kept !== null) {
      try {
        return { ...spec.empty, ...(JSON.parse(kept) as Partial<T>) };
      } catch {
        // Not something this form wrote. Fall through to what is stored.
      }
    }
    return spec.stored(record) ?? spec.empty;
  });
  const [value, setValue] = useState<T>(opened);
  useEffect(() => forgetKeptDraft(draftKey), [draftKey]);

  const [outcome, setOutcome] = useState<"saved" | "deleted" | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [emptyNotice, setEmptyNotice] = useState(false);

  const save = useMutation({
    mutationFn: () => spec.save(day, value),
    onSuccess: () => {
      setOutcome("saved");
      forgetKeptDraft(draftKey);
      return refreshCheckIns(queryClient);
    },
  });
  const remove = useMutation({
    mutationFn: () => deleteEntry(day, spec.kind),
    onSuccess: () => {
      setValue(spec.empty);
      setOutcome("deleted");
      setConfirming(false);
      return refreshCheckIns(queryClient);
    },
  });

  const exists = spec.stored(record) !== null;
  const tooLong = spec.tooLong(value);
  const busy = save.isPending || remove.isPending;
  const { support, checkNow } = useSupport({
    writing: spec.writing(value),
    // An answer over its limit is never sent, so pressing Save will not read it.
    cannotBeSent: tooLong,
    // The person's own earlier words, which this screen shows back to them.
    shownBack: [...spec.writing(opened), ...spec.carried(record)],
  });

  const change = (next: T) => {
    setValue(next);
    setOutcome(null);
    setEmptyNotice(false);
  };

  const deleteControls = exists && (
    <div className="mt-6 border-t border-stone-200 pt-4 text-sm dark:border-stone-800">
      {confirming ? (
        <div className="flex flex-wrap items-center gap-2">
          <span>Delete this entry for good?</span>
          <button
            type="button"
            className={dangerButton}
            disabled={busy}
            onClick={() => remove.mutate()}
          >
            {remove.isPending ? "Deleting…" : "Delete"}
          </button>
          <button type="button" className={quietButton} onClick={() => setConfirming(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <button type="button" className={quietButton} onClick={() => setConfirming(true)}>
          Delete this entry
        </button>
      )}
      {remove.isError && (
        <div className="mt-2">
          <SaveProblem error={remove.error} />
        </div>
      )}
    </div>
  );

  if (!record.canChange) {
    const stored = spec.stored(record);
    return (
      <div>
        <p className="rounded-lg bg-stone-100 p-3 text-sm dark:bg-stone-900">
          This day can't be filled in or changed
          {stored === null ? "." : ", but what is in it can be deleted."}
        </p>
        {outcome === "deleted" && (
          <p role="status" className="mt-4 text-sm">
            Deleted.
          </p>
        )}
        {stored !== null && <div className="mt-6 space-y-4">{spec.read(stored)}</div>}
        <Support text={support} />
        {deleteControls}
      </div>
    );
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || tooLong) return;
        // Before anything is sent, so that it does not depend on the answer.
        checkNow();
        if (spec.isEmpty(value)) {
          setEmptyNotice(true);
          return;
        }
        setOutcome(null);
        save.mutate();
      }}
    >
      {/* Not while it is being saved: what was typed then would not be in what was sent. */}
      <fieldset disabled={busy} className="min-w-0 space-y-6">
        {spec.fields(value, change, record)}
      </fieldset>

      <Support text={support} />

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <button type="submit" className={mainButton} disabled={busy || tooLong}>
          {save.isPending ? "Saving…" : spec.saveLabel}
        </button>
        {outcome === "saved" && (
          <p role="status" className="text-sm">
            Saved. It can be changed until {shortDay(addDays(day, DAYS_OPEN_FOR_CHANGES))}.
          </p>
        )}
        {outcome === "deleted" && (
          <p role="status" className="text-sm">
            Deleted.
          </p>
        )}
      </div>
      {tooLong && (
        <p role="status" className="mt-2 text-sm text-red-700 dark:text-red-400">
          One of your answers is over its limit, so this can't be saved yet. Nothing has been cut
          off.
        </p>
      )}
      {emptyNotice && (
        <p role="status" className="mt-2 text-sm">
          There is nothing to save yet. Answer any one of the questions.
        </p>
      )}
      {save.isError && (
        <div className="mt-3">
          <SaveProblem
            error={save.error}
            onLeave={() => keepDraft(draftKey, JSON.stringify(value))}
          />
        </div>
      )}
      {deleteControls}
    </form>
  );
}

function Read({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <p className="text-sm font-medium text-stone-600 dark:text-stone-400">{label}</p>
      <div className="mt-0.5 whitespace-pre-wrap break-words">{children}</div>
    </div>
  );
}

function Carried({ title, children }: { title: string; children: ReactNode }) {
  return (
    <aside className="rounded-lg bg-stone-100 p-3 text-sm dark:bg-stone-900">
      <p className="font-medium">{title}</p>
      <div className="mt-1 whitespace-pre-wrap break-words">{children}</div>
    </aside>
  );
}

interface MorningForm {
  mentalLoad: MentalLoad | null;
  goals: [string, string, string];
  note: string;
}

const GOAL_LABELS = ["First thing", "Second thing (optional)", "Third thing (optional)"] as const;

const MORNING: EntrySpec<MorningForm> = {
  kind: "morning",
  title: "Morning check-in",
  intro: "Set the tone for the day ahead.",
  saveLabel: "Save check-in",
  empty: { mentalLoad: null, goals: ["", "", ""], note: "" },
  stored: ({ morning }) =>
    morning && {
      mentalLoad: morning.mentalLoad,
      goals: [
        text(morning.goals[0] ?? null),
        text(morning.goals[1] ?? null),
        text(morning.goals[2] ?? null),
      ],
      note: text(morning.note),
    },
  writing: (value) => [...value.goals, value.note],
  carried: (record) => [record.previous.intention],
  tooLong: (value) =>
    overBy(value.note, MAX_ENTRY_CHARS) > 0 ||
    value.goals.some((goal) => overBy(goal, MAX_GOAL_CHARS) > 0),
  isEmpty: (value) =>
    value.mentalLoad === null &&
    value.note.trim() === "" &&
    value.goals.every((goal) => goal.trim() === ""),
  save: (day, value) =>
    saveMorning(day, {
      mentalLoad: value.mentalLoad,
      goals: value.goals.filter((goal) => goal.trim() !== ""),
      note: answer(value.note),
    }),
  fields: (value, change, record) => (
    <>
      {record.previous.intention !== null && (
        <Carried title="The evening before, you wrote for this day">
          {record.previous.intention}
        </Carried>
      )}
      <Choices
        legend="How clear is your mind right now?"
        options={MENTAL_LOADS}
        labels={MENTAL_LOAD_LABELS}
        value={value.mentalLoad}
        onChange={(mentalLoad) => change({ ...value, mentalLoad })}
      />
      <fieldset>
        <legend className="font-medium">
          What are one to three small things you can do today?
        </legend>
        <div className="space-y-2">
          {GOAL_LABELS.map((label, index) => (
            <LineAnswer
              key={label}
              label={label}
              labelHidden
              value={value.goals[index] ?? ""}
              max={MAX_GOAL_CHARS}
              placeholder={index === 0 ? "For example, drink a glass of water" : label}
              onChange={(goal) => {
                const goals: MorningForm["goals"] = [...value.goals];
                goals[index] = goal;
                change({ ...value, goals });
              }}
            />
          ))}
        </div>
      </fieldset>
      <TextAnswer
        label="Anything else on your mind?"
        value={value.note}
        max={MAX_ENTRY_CHARS}
        onChange={(note) => change({ ...value, note })}
      />
    </>
  ),
  read: (value) => (
    <>
      {value.mentalLoad !== null && (
        <Read label="How clear your mind was">{MENTAL_LOAD_LABELS[value.mentalLoad]}</Read>
      )}
      {value.goals.some((goal) => goal !== "") && (
        <Read label="Small things to do">
          <Lines lines={value.goals.filter((goal) => goal !== "")} />
        </Read>
      )}
      {value.note !== "" && <Read label="Anything else on your mind">{value.note}</Read>}
    </>
  ),
};

interface EveningForm {
  mood: Mood | null;
  wentWell: string;
  wasHard: string;
  intention: string;
}

const EVENING: EntrySpec<EveningForm> = {
  kind: "evening",
  title: "Evening reflection",
  intro: "A moment to close the loop on your day.",
  saveLabel: "Save reflection",
  empty: { mood: null, wentWell: "", wasHard: "", intention: "" },
  stored: ({ evening }) =>
    evening && {
      mood: evening.mood,
      wentWell: text(evening.wentWell),
      wasHard: text(evening.wasHard),
      intention: text(evening.intention),
    },
  writing: (value) => [value.wentWell, value.wasHard, value.intention],
  carried: (record) => record.morning?.goals ?? [],
  tooLong: (value) =>
    [value.wentWell, value.wasHard, value.intention].some(
      (written) => overBy(written, MAX_ENTRY_CHARS) > 0,
    ),
  isEmpty: (value) =>
    value.mood === null &&
    [value.wentWell, value.wasHard, value.intention].every((written) => written.trim() === ""),
  save: (day, value) =>
    saveEvening(day, {
      mood: value.mood,
      wentWell: answer(value.wentWell),
      wasHard: answer(value.wasHard),
      intention: answer(value.intention),
    }),
  fields: (value, change, record) => (
    <>
      {record.morning !== null && record.morning.goals.length > 0 && (
        <Carried title="That morning you set out to">
          <Lines lines={record.morning.goals} />
        </Carried>
      )}
      <Choices
        legend="Overall, how was your day?"
        options={MOODS}
        labels={MOOD_LABELS}
        value={value.mood}
        onChange={(mood) => change({ ...value, mood })}
      />
      <TextAnswer
        label="What went well?"
        placeholder="Even small wins count"
        value={value.wentWell}
        max={MAX_ENTRY_CHARS}
        onChange={(wentWell) => change({ ...value, wentWell })}
      />
      <TextAnswer
        label="What was hard?"
        placeholder="What felt difficult or draining?"
        value={value.wasHard}
        max={MAX_ENTRY_CHARS}
        onChange={(wasHard) => change({ ...value, wasHard })}
      />
      <TextAnswer
        label="Intention for tomorrow"
        placeholder="One thing you want to carry into tomorrow"
        value={value.intention}
        max={MAX_ENTRY_CHARS}
        rows={2}
        onChange={(intention) => change({ ...value, intention })}
      />
    </>
  ),
  read: (value) => (
    <>
      {value.mood !== null && <Read label="How the day was">{MOOD_LABELS[value.mood]}</Read>}
      {value.wentWell !== "" && <Read label="What went well">{value.wentWell}</Read>}
      {value.wasHard !== "" && <Read label="What was hard">{value.wasHard}</Read>}
      {value.intention !== "" && <Read label="Intention for the next day">{value.intention}</Read>}
    </>
  ),
};

interface GratitudeForm {
  content: string;
}

const GRATITUDE: EntrySpec<GratitudeForm> = {
  kind: "gratitude",
  title: "Gratitude",
  intro: "A small practice to notice what you're thankful for.",
  saveLabel: "Save",
  empty: { content: "" },
  stored: ({ gratitude }) => gratitude && { content: gratitude.content },
  writing: (value) => [value.content],
  carried: () => [],
  tooLong: (value) => overBy(value.content, MAX_ENTRY_CHARS) > 0,
  isEmpty: (value) => value.content.trim() === "",
  save: (day, value) => saveGratitude(day, value.content),
  fields: (value, change) => (
    <TextAnswer
      label="What are you grateful for today?"
      placeholder="A kind word, a quiet moment, a small win"
      value={value.content}
      max={MAX_ENTRY_CHARS}
      rows={5}
      onChange={(content) => change({ content })}
    />
  ),
  read: (value) => <Read label="What you were grateful for">{value.content}</Read>,
};

export const Morning = () => <EntryPage spec={MORNING} />;
export const Evening = () => <EntryPage spec={EVENING} />;
export const Gratitude = () => <EntryPage spec={GRATITUDE} />;

/** For a link that means "today's", such as one in a reminder: /morning, /evening, /gratitude. */
export function TodaysEntry({ kind }: { kind: EntryKind }) {
  return <Navigate replace to={`/day/${deviceDay()}/${kind}`} />;
}
