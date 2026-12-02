import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";
import { deleteAccount, EXPORT_URL } from "../api.ts";

const quietButton =
  "rounded-full border border-stone-300 bg-white/70 px-3.5 py-1.5 text-sm font-medium text-stone-700 shadow-sm shadow-stone-900/5 hover:bg-stone-100 disabled:opacity-60 dark:border-stone-700 dark:bg-stone-900/60 dark:text-stone-200 dark:hover:bg-stone-800";

/** A plain link on purpose: the browser saves the file itself. */
export function DownloadMyData() {
  return (
    <a href={EXPORT_URL} download className={`${quietButton} inline-block`}>
      Download my data
    </a>
  );
}

const CONFIRM_WORD = "DELETE";

/**
 * Deleting is permanent, so it takes two deliberate steps: open the form, then type
 * the confirmation word.
 */
export function DeleteAccount() {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const inputId = useId();
  const remove = useMutation({ mutationFn: deleteAccount });

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={quietButton}>
        Delete my account
      </button>
    );
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (typed === CONFIRM_WORD) remove.mutate();
      }}
      className="w-full rounded-lg border border-red-300 p-4 text-left dark:border-red-900"
    >
      <p className="font-medium">Delete your account and everything in it?</p>
      <p className="mt-1 text-sm text-stone-600 dark:text-stone-400">
        Everything saved in your account is removed from our database straight away, and your
        sign-in is removed too. This cannot be undone. Copies held in backups disappear as those
        backups expire. If a code was texted to a mobile number in the last day, a record of when,
        not tied to your account, stays for about a day; the privacy page says why.
      </p>
      <label htmlFor={inputId} className="mt-3 block text-sm">
        Type {CONFIRM_WORD} to confirm
      </label>
      <input
        id={inputId}
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        autoComplete="off"
        className="mt-1 w-full rounded-lg border border-stone-300 bg-transparent px-3 py-1.5 dark:border-stone-700"
      />
      {remove.isError && (
        <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-400">
          Your account was not deleted. Please try again.
        </p>
      )}
      <div className="mt-3 flex gap-2">
        <button
          type="submit"
          disabled={typed !== CONFIRM_WORD || remove.isPending}
          className="rounded-full bg-red-700 px-3.5 py-1.5 text-sm font-medium text-white hover:bg-red-800 disabled:opacity-50"
        >
          {remove.isPending ? "Deleting…" : "Delete everything"}
        </button>
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            setTyped("");
          }}
          className={quietButton}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
