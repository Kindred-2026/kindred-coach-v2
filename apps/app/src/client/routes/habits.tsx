import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import {
  type Habit,
  type HabitProgress,
  MAX_HABIT_DESCRIPTION_CHARS,
  MAX_HABIT_NAME_CHARS,
} from "../../shared/checkins.ts";
import { addHabit, changeHabit, deleteHabit } from "../api.ts";
import { AlwaysThere } from "../components/crisis-support.tsx";
import {
  dangerButton,
  LineAnswer,
  Loading,
  LoadProblem,
  mainButton,
  overBy,
  quietButton,
  SaveProblem,
  Support,
  useSupport,
} from "../components/entry.tsx";
import { countDays, refreshCheckIns, useHabits, useNow, useProgress } from "../days.ts";

/**
 * Where habits are added, renamed, set aside and deleted. They are ticked on the
 * Today page, and on the page of any day in the last week.
 *
 * Setting a habit aside keeps every day it was done; deleting removes them. Both are
 * offered, and the delete says which is which.
 */
export function Habits() {
  const { today } = useNow();
  const habits = useHabits();
  const progress = useProgress(today, 7);
  const kept = habits.data?.filter((habit) => habit.archivedOn === null) ?? [];
  const aside = habits.data?.filter((habit) => habit.archivedOn !== null) ?? [];

  return (
    <div className="mx-auto max-w-xl">
      <Link to="/" className="text-sm text-stone-600 underline dark:text-stone-400">
        Back to Today
      </Link>
      <h1 className="mt-3 text-2xl font-semibold">Habits</h1>
      <p className="mt-1 text-stone-600 dark:text-stone-400">
        Build consistency, one day at a time. Tick them off on the Today page.
      </p>

      <div className="mt-6">
        {habits.isPending ? (
          <Loading />
        ) : habits.data === undefined ? (
          <LoadProblem
            what="your habits"
            error={habits.error}
            onRetry={() => void habits.refetch()}
          />
        ) : (
          <>
            {kept.length === 0 ? (
              <p className="text-stone-600 dark:text-stone-400">
                No habits yet. Start with one small thing you want to do consistently.
              </p>
            ) : (
              <ul className="space-y-3">
                {kept.map((habit) => (
                  <li key={habit.id}>
                    <Kept
                      habit={habit}
                      progress={progress.data?.habits.find((each) => each.id === habit.id)}
                      today={today}
                    />
                  </li>
                ))}
              </ul>
            )}

            <NewHabit today={today} />

            {aside.length > 0 && (
              <details className="mt-8 border-t border-stone-200 pt-4 dark:border-stone-800">
                <summary className="cursor-pointer text-sm font-medium text-stone-600 dark:text-stone-400">
                  Set aside ({aside.length})
                </summary>
                <ul className="mt-3 space-y-3">
                  {aside.map((habit) => (
                    <li key={habit.id}>
                      <SetAside habit={habit} today={today} />
                    </li>
                  ))}
                </ul>
              </details>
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

/**
 * True when a habit form holds something that pressing its button would not send: a
 * name or note over its limit, or a note with no name. The word patterns are then run
 * on it as it stands, because nothing else will read it.
 */
const cannotBeSent = (name: string, description: string) =>
  overBy(name, MAX_HABIT_NAME_CHARS) > 0 ||
  overBy(description, MAX_HABIT_DESCRIPTION_CHARS) > 0 ||
  (name.trim() === "" && description.trim() !== "");

function NewHabit({ today }: { today: string }) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const add = useMutation({
    mutationFn: () =>
      addHabit({
        name,
        description: description.trim() === "" ? null : description,
        startedOn: today,
      }),
    onSuccess: () => {
      setName("");
      setDescription("");
      return refreshCheckIns(queryClient);
    },
  });
  const tooLong =
    overBy(name, MAX_HABIT_NAME_CHARS) > 0 || overBy(description, MAX_HABIT_DESCRIPTION_CHARS) > 0;
  const { support, checkNow } = useSupport({
    writing: [name, description],
    cannotBeSent: cannotBeSent(name, description),
  });

  return (
    <form
      className="mt-8 space-y-3 rounded-lg border border-stone-200 p-4 dark:border-stone-800"
      onSubmit={(event) => {
        event.preventDefault();
        checkNow();
        if (add.isPending || tooLong || name.trim() === "") return;
        add.mutate();
      }}
    >
      <h2 className="font-semibold">Add a habit</h2>
      <LineAnswer
        label="Habit"
        value={name}
        onChange={setName}
        max={MAX_HABIT_NAME_CHARS}
        placeholder="For example, an evening walk"
      />
      <LineAnswer
        label="Why it matters (optional)"
        value={description}
        onChange={setDescription}
        max={MAX_HABIT_DESCRIPTION_CHARS}
      />
      <button
        type="submit"
        className={mainButton}
        disabled={add.isPending || tooLong || name.trim() === ""}
      >
        {add.isPending ? "Adding…" : "Add habit"}
      </button>
      {add.isError && <SaveProblem error={add.error} />}
      <Support text={support} />
    </form>
  );
}

function streakLine(progress: HabitProgress): string {
  const { streak, doneDays, keptDays } = progress;
  const parts = [
    streak.current > 0 ? `${countDays(streak.current)} in a row` : "Start a new streak today",
  ];
  if (streak.longest > streak.current) parts.push(`longest ${countDays(streak.longest)}`);
  if (keptDays > 0) parts.push(`done ${doneDays} of the last ${countDays(keptDays)}`);
  return parts.join(" · ");
}

function Kept(props: { habit: Habit; progress: HabitProgress | undefined; today: string }) {
  const { habit } = props;
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<"view" | "edit" | "delete">("view");
  const [name, setName] = useState(habit.name);
  const [description, setDescription] = useState(habit.description ?? "");
  const done = () => {
    setMode("view");
    return refreshCheckIns(queryClient);
  };
  const rename = useMutation({
    mutationFn: () =>
      changeHabit(habit.id, { name, description: description.trim() === "" ? null : description }),
    onSuccess: done,
  });
  const setAside = useMutation({
    mutationFn: () => changeHabit(habit.id, { setAsideOn: props.today }),
    onSuccess: done,
  });
  const tooLong =
    overBy(name, MAX_HABIT_NAME_CHARS) > 0 || overBy(description, MAX_HABIT_DESCRIPTION_CHARS) > 0;
  const { support, checkNow } = useSupport({
    writing: [name, description],
    cannotBeSent: mode === "edit" && cannotBeSent(name, description),
  });

  return (
    <div className="rounded-lg border border-stone-200 p-4 dark:border-stone-800">
      {mode === "edit" ? (
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            checkNow();
            if (rename.isPending || tooLong || name.trim() === "") return;
            rename.mutate();
          }}
        >
          <LineAnswer label="Habit" value={name} onChange={setName} max={MAX_HABIT_NAME_CHARS} />
          <LineAnswer
            label="Why it matters (optional)"
            value={description}
            onChange={setDescription}
            max={MAX_HABIT_DESCRIPTION_CHARS}
          />
          <div className="flex gap-2">
            <button
              type="submit"
              className={quietButton}
              disabled={rename.isPending || tooLong || name.trim() === ""}
            >
              {rename.isPending ? "Saving…" : "Save"}
            </button>
            <button
              type="button"
              className={quietButton}
              onClick={() => {
                setName(habit.name);
                setDescription(habit.description ?? "");
                setMode("view");
              }}
            >
              Cancel
            </button>
          </div>
          {rename.isError && <SaveProblem error={rename.error} />}
        </form>
      ) : (
        <>
          <h2 className="break-words font-semibold">{habit.name}</h2>
          {habit.description !== null && (
            <p className="break-words text-sm text-stone-700 dark:text-stone-300">
              {habit.description}
            </p>
          )}
          {props.progress !== undefined && (
            <p className="mt-1 text-sm text-stone-600 dark:text-stone-400">
              {streakLine(props.progress)}
            </p>
          )}
          {mode === "delete" ? (
            <DeleteHabit habit={habit} onCancel={() => setMode("view")} />
          ) : (
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                className={quietButton}
                onClick={() => {
                  setMode("edit");
                  // The form opens on the habit's own words: read them as it does.
                  checkNow();
                }}
              >
                Rename
              </button>
              <button
                type="button"
                className={quietButton}
                disabled={setAside.isPending}
                onClick={() => setAside.mutate()}
              >
                {setAside.isPending ? "Setting aside…" : "Set aside"}
              </button>
              <button type="button" className={quietButton} onClick={() => setMode("delete")}>
                Delete
              </button>
            </div>
          )}
          {setAside.isError && (
            <div className="mt-2">
              <SaveProblem error={setAside.error} />
            </div>
          )}
        </>
      )}
      <Support text={support} />
    </div>
  );
}

function SetAside({ habit, today }: { habit: Habit; today: string }) {
  const queryClient = useQueryClient();
  const [deleting, setDeleting] = useState(false);
  const bringBack = useMutation({
    mutationFn: () => changeHabit(habit.id, { bringBackOn: today }),
    onSuccess: () => refreshCheckIns(queryClient),
  });
  return (
    <div className="text-sm">
      <p className="break-words font-medium">{habit.name}</p>
      {deleting ? (
        <DeleteHabit habit={habit} onCancel={() => setDeleting(false)} />
      ) : (
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            className={quietButton}
            disabled={bringBack.isPending}
            onClick={() => bringBack.mutate()}
          >
            {bringBack.isPending ? "Bringing back…" : "Bring back"}
          </button>
          <button type="button" className={quietButton} onClick={() => setDeleting(true)}>
            Delete
          </button>
        </div>
      )}
      {bringBack.isError && (
        <div className="mt-2">
          <SaveProblem error={bringBack.error} />
        </div>
      )}
    </div>
  );
}

function DeleteHabit({ habit, onCancel }: { habit: Habit; onCancel: () => void }) {
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () => deleteHabit(habit.id),
    onSuccess: () => refreshCheckIns(queryClient),
  });
  return (
    <div className="mt-3 text-sm">
      <p>
        This permanently removes "{habit.name}" and every day it was ticked.
        {habit.archivedOn === null && " To keep those days, set it aside instead."}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          className={dangerButton}
          disabled={remove.isPending}
          onClick={() => remove.mutate()}
        >
          {remove.isPending ? "Deleting…" : "Delete for good"}
        </button>
        <button type="button" className={quietButton} onClick={onCancel}>
          Cancel
        </button>
      </div>
      {remove.isError && (
        <div className="mt-2">
          <SaveProblem error={remove.error} />
        </div>
      )}
    </div>
  );
}
