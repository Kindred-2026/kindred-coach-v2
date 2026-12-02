import { useEffect, useId, useState } from "react";
import { supportFor } from "../../shared/checkin-support.ts";
import { ApiError, signInUrl } from "../api.ts";
import { CrisisSupport } from "./crisis-support.tsx";

/*
 * The pieces every check-in form is made of. None has a `maxLength`: that would cut a
 * long paste short without a word. An answer over its limit is said to be over, by how
 * much, and is not sent until it is shortened.
 */

export const quietButton =
  "rounded-full border border-stone-300 bg-white/70 px-3.5 py-1.5 text-sm font-medium text-stone-700 shadow-sm shadow-stone-900/5 hover:bg-stone-100 disabled:opacity-60 dark:border-stone-700 dark:bg-stone-900/60 dark:text-stone-200 dark:hover:bg-stone-800";
export const mainButton =
  "rounded-full bg-brand px-5 py-2.5 font-medium text-white shadow-sm shadow-brand/30 hover:bg-brand-strong disabled:opacity-60";
export const dangerButton =
  "rounded-full bg-red-700 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-60";
const box =
  "mt-1.5 w-full rounded-lg border border-stone-300 bg-white px-3 py-2 dark:border-stone-700 dark:bg-stone-900";

/** How far over its limit an answer is. Zero when it fits. */
export const overBy = (text: string, max: number) => Math.max(0, text.trim().length - max);

function Count({ id, text, max }: { id: string; text: string; max: number }) {
  const over = overBy(text, max);
  const left = max - text.trim().length;
  if (over === 0 && left > 200) return null;
  return (
    <p
      id={id}
      className={`mt-1 text-sm ${over > 0 ? "text-red-700 dark:text-red-400" : "text-stone-500"}`}
    >
      {over > 0
        ? `${over.toLocaleString("en-CA")} over the limit of ${max.toLocaleString("en-CA")} characters. Nothing has been cut off.`
        : `${left.toLocaleString("en-CA")} characters left.`}
    </p>
  );
}

/** A question answered in a few sentences. */
export function TextAnswer(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  max: number;
  placeholder?: string;
  rows?: number;
}) {
  const id = useId();
  const over = overBy(props.value, props.max) > 0;
  return (
    <div>
      <label htmlFor={id} className="block font-medium">
        {props.label}
      </label>
      <textarea
        id={id}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        rows={props.rows ?? 3}
        placeholder={props.placeholder}
        aria-invalid={over}
        aria-describedby={`${id}-count`}
        className={`${box} resize-y`}
      />
      <Count id={`${id}-count`} text={props.value} max={props.max} />
    </div>
  );
}

/** A question answered in one line. `label` is always given; it can be hidden from sight. */
export function LineAnswer(props: {
  label: string;
  labelHidden?: boolean;
  value: string;
  onChange: (value: string) => void;
  max: number;
  placeholder?: string;
}) {
  const id = useId();
  const over = overBy(props.value, props.max) > 0;
  return (
    <div>
      <label htmlFor={id} className={props.labelHidden ? "sr-only" : "block font-medium"}>
        {props.label}
      </label>
      <input
        id={id}
        type="text"
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        placeholder={props.placeholder}
        aria-invalid={over}
        aria-describedby={`${id}-count`}
        className={box}
      />
      <Count id={`${id}-count`} text={props.value} max={props.max} />
    </div>
  );
}

/**
 * A question answered by choosing one of a few. Nothing is chosen until the person
 * chooses, and a choice can be taken back: no answer is recorded for them.
 */
export function Choices<T extends string>(props: {
  legend: string;
  options: readonly T[];
  labels: Record<T, string>;
  value: T | null;
  onChange: (value: T | null) => void;
}) {
  const name = useId();
  return (
    <fieldset>
      <legend className="font-medium">{props.legend}</legend>
      <div className="mt-2 flex flex-wrap gap-2">
        {props.options.map((option) => (
          <label
            key={option}
            className="cursor-pointer rounded-lg border border-stone-300 px-3 py-2 text-sm has-checked:border-brand has-checked:bg-brand has-checked:text-white has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-brand dark:border-stone-700"
          >
            <input
              type="radio"
              name={name}
              className="sr-only"
              checked={props.value === option}
              onChange={() => props.onChange(option)}
            />
            {props.labels[option]}
          </label>
        ))}
      </div>
      {props.value !== null && (
        <button
          type="button"
          className="mt-2 text-sm text-stone-600 underline dark:text-stone-400"
          onClick={() => props.onChange(null)}
        >
          Clear this answer
        </button>
      )}
    </fieldset>
  );
}

/**
 * Why something was not saved, and the one thing to do about it when there is one.
 * `onLeave` runs before the page is left, to keep what was written for the way back.
 */
export function SaveProblem({ error, onLeave }: { error: unknown; onLeave?: () => void }) {
  const signedOut = error instanceof ApiError && error.status === 401;
  const termsChanged = error instanceof ApiError && error.code === "agreement_required";
  return (
    <div role="alert" className="text-sm text-red-700 dark:text-red-400">
      {signedOut ? (
        <p>
          You have been signed out, so this was not saved.{" "}
          <a href={signInUrl()} className="underline" onClick={onLeave}>
            Sign in again
          </a>
        </p>
      ) : termsChanged ? (
        <p>
          Our terms have changed, so this was not saved. Reload to read and agree to them.{" "}
          <button
            type="button"
            className="underline"
            onClick={() => {
              onLeave?.();
              window.location.reload();
            }}
          >
            Reload
          </button>
        </p>
      ) : (
        <p>
          {error instanceof ApiError
            ? error.message
            : "We couldn't reach Kindred Coach, so this was not saved. Check your connection and try again."}
        </p>
      )}
      {(signedOut || termsChanged) && onLeave !== undefined && (
        <p className="mt-1 text-stone-700 dark:text-stone-300">
          What you have written will still be here afterwards.
        </p>
      )}
    </div>
  );
}

/** For a screen that has nothing to show yet, or could not load what it shows. */
export function Loading() {
  return (
    <p role="status" className="text-stone-500">
      Loading…
    </p>
  );
}

/**
 * Why a screen could not load what it shows. A retry is offered only when a retry can
 * work: someone who has been signed out, or whose device has the wrong date, is told
 * that, not told to check their connection.
 */
export function LoadProblem(props: { what: string; error: unknown; onRetry: () => void }) {
  const { error } = props;
  const signedOut = error instanceof ApiError && error.status === 401;
  const termsChanged = error instanceof ApiError && error.code === "agreement_required";
  const wrongDate = error instanceof ApiError && error.code === "not_today";
  return (
    <div role="alert">
      <p className="font-medium">We couldn't load {props.what}.</p>
      <p className="mt-1 text-sm text-stone-600 dark:text-stone-400">
        {signedOut
          ? "You have been signed out. Nothing has been lost."
          : termsChanged
            ? "Our terms have changed. Reload to read and agree to them. Nothing has been lost."
            : wrongDate
              ? error.message
              : "Nothing has been lost. Check your connection and try again."}
      </p>
      {signedOut ? (
        <a href={signInUrl()} className={`${quietButton} mt-3 inline-block`}>
          Sign in again
        </a>
      ) : termsChanged ? (
        <button
          type="button"
          className={`${quietButton} mt-3`}
          onClick={() => window.location.reload()}
        >
          Reload
        </button>
      ) : (
        <button type="button" className={`${quietButton} mt-3`} onClick={props.onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

/**
 * Decides when the helplines are shown beside something a person is writing in a
 * check-in. Nothing here is sent anywhere: the word patterns run in the browser.
 *
 * They are shown:
 * - when `checkNow` is called (Save was pressed) and the writing matches;
 * - while the writing matches and cannot be sent at all, so that pressing Save would
 *   never read it (an answer over its limit, a form missing something required);
 * - from the start, when `shownBack` matches: the person's own earlier words, which the
 *   screen is showing back to them.
 *
 * Once shown they stay for as long as the screen does, whatever is typed afterwards.
 */
export function useSupport(input: {
  writing: readonly (string | null)[];
  cannotBeSent: boolean;
  shownBack?: readonly (string | null)[];
}): { support: string | null; checkNow: () => void } {
  const [kept, setKept] = useState<string | null>(() => supportFor(input.shownBack ?? []));
  const now = input.cannotBeSent ? supportFor(input.writing) : null;
  useEffect(() => {
    if (now !== null) setKept((shown) => shown ?? now);
  }, [now]);
  return {
    support: kept ?? now,
    checkNow: () => setKept((shown) => shown ?? supportFor(input.writing)),
  };
}

/**
 * The helplines, beside the writing that called for them. Announced when they appear:
 * the place for them is always on the page, and stays empty until there is something to say.
 */
export function Support({ text }: { text: string | null }) {
  return (
    <div role="alert" className={text === null ? undefined : "mt-6"}>
      {text !== null && <CrisisSupport text={text} />}
    </div>
  );
}

/** A short list of one-line answers, in the order they were written. */
export function Lines({ lines }: { lines: readonly string[] }) {
  return (
    <ul className="list-disc pl-5">
      {lines.map((line, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: never reordered, and two lines can say the same thing
        <li key={index} className="break-words">
          {line}
        </li>
      ))}
    </ul>
  );
}
