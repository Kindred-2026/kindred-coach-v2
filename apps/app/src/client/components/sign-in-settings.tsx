import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import {
  isUsername,
  mustKeepSecondStep,
  type SecondStep,
  USERNAME_MAX,
  USERNAME_MIN,
} from "../../shared/sign-in.ts";
import {
  ApiError,
  addSecondStep,
  changePassword,
  fetchSignInSettings,
  needsSignInAgain,
  removeSignInMethod,
  SIGN_IN_AGAIN_URL,
  saveUsername,
} from "../api.ts";
import { quietButton } from "./entry.tsx";

const signInQueryKey = ["account", "sign-in"] as const;
const note = "mt-1 text-sm text-stone-600 dark:text-stone-400";
const alert = "mt-2 text-sm text-red-700 dark:text-red-400";

const SECOND_STEP_NAMES: Record<SecondStep["kind"], string> = {
  app: "A code from an authenticator app",
  key: "A security key",
  email: "A code sent to your email address",
};

function addedOn(addedAt: string | null): string {
  if (!addedAt) return "";
  const date = new Date(addedAt);
  if (Number.isNaN(date.getTime())) return "";
  return `, added ${date.toLocaleDateString(undefined, { dateStyle: "medium" })}`;
}

/**
 * What to say under a change that did not go through. The most common reason is not a
 * fault: the server wants a sign-in from the last few minutes before it changes how
 * someone signs in, so the person is offered that, and comes back to this page.
 */
function Problem({ error }: { error: unknown }) {
  if (needsSignInAgain(error)) {
    return (
      <p role="alert" className={note}>
        To keep your account safe, sign in again first.{" "}
        <a href={SIGN_IN_AGAIN_URL} className="underline">
          Sign in again
        </a>
        , then come back and repeat this.
      </p>
    );
  }
  const message =
    error instanceof ApiError && (error.code === "keep_two" || error.status === 409)
      ? error.message
      : "That didn't work. Please try again.";
  return (
    <p role="alert" className={alert}>
      {message}
    </p>
  );
}

/**
 * How the person signs in, and the ways they can pass the second step when Auth0 asks
 * for one (when it asks is decided in the Auth0 tenant). Shown on the Account page. Passwords, passkeys and codes are entered on
 * Auth0's pages, never on ours; this only lists what exists and starts the changes.
 */
export function SignInSettings() {
  const settings = useQuery({ queryKey: signInQueryKey, queryFn: fetchSignInSettings });

  if (settings.isPending) return <p className={note}>Loading…</p>;
  if (settings.isError) {
    return (
      <div>
        <p role="alert" className={alert}>
          Your sign-in settings could not be loaded.
        </p>
        <button type="button" className={`${quietButton} mt-3`} onClick={() => settings.refetch()}>
          Try again
        </button>
      </div>
    );
  }
  if (!settings.data.managedHere) {
    return (
      <p className={note}>
        You sign in through another company, such as Google. Your password and any second step are
        changed in your account with that company.
      </p>
    );
  }

  const { username, passkeys, secondSteps } = settings.data;
  return (
    <div className="space-y-8">
      <div>
        <h3 className="font-medium">Username</h3>
        <Username current={username} />
      </div>
      <div>
        <h3 className="font-medium">Password</h3>
        <Password />
      </div>
      <div>
        <h3 className="font-medium">Passkeys</h3>
        <p className={note}>
          A passkey signs you in with your fingerprint, face or device PIN instead of a password.
          You are offered one after you sign in with your password on a device that can keep it.
        </p>
        {passkeys.length === 0 ? (
          <p className={note}>You have no passkeys yet.</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {passkeys.map((passkey) => (
              <Method
                key={passkey.id}
                id={passkey.id}
                label={`${passkey.name ?? "Passkey"}${addedOn(passkey.addedAt)}`}
              />
            ))}
          </ul>
        )}
      </div>
      <div>
        <h3 className="font-medium">Second step</h3>
        <p className={note}>
          Sometimes signing in takes a second step after your password or passkey. These are the
          ways you can pass it. Keep at least two, so that losing one does not lock you out.
        </p>
        {secondSteps.length === 0 ? (
          <p className={note}>You have no second step set up.</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {secondSteps.map((step) => (
              <Method
                key={step.id ?? step.kind}
                id={mustKeepSecondStep(secondSteps) ? null : step.id}
                label={`${SECOND_STEP_NAMES[step.kind]}${step.name ? ` (${step.name})` : ""}${addedOn(step.addedAt)}`}
              />
            ))}
          </ul>
        )}
        <AddSecondStep />
      </div>
    </div>
  );
}

/** One passkey or second-step method. `id` is null when it cannot be removed. */
function Method({ id, label }: { id: string | null; label: string }) {
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: removeSignInMethod,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: signInQueryKey }),
  });
  return (
    <li className="text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>{label}</span>
        {id !== null && (
          <button
            type="button"
            className={quietButton}
            disabled={remove.isPending}
            onClick={() => remove.mutate(id)}
          >
            {remove.isPending ? "Removing…" : "Remove"}
          </button>
        )}
      </div>
      {remove.isError && <Problem error={remove.error} />}
    </li>
  );
}

function Username({ current }: { current: string | null }) {
  const queryClient = useQueryClient();
  const inputId = useId();
  const [typed, setTyped] = useState(current ?? "");
  const save = useMutation({
    mutationFn: saveUsername,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: signInQueryKey }),
  });
  const wanted = typed.trim();
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (isUsername(wanted)) save.mutate(wanted);
      }}
    >
      <label htmlFor={inputId} className={`${note} block`}>
        You can sign in with a username instead of your email address. {USERNAME_MIN} to{" "}
        {USERNAME_MAX} letters, digits, dots, dashes or underscores, with at least one letter.
      </label>
      <div className="mt-2 flex flex-wrap gap-2">
        <input
          id={inputId}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={USERNAME_MAX}
          className="rounded-lg border border-stone-300 bg-transparent px-3 py-1.5 text-sm dark:border-stone-700"
        />
        <button
          type="submit"
          className={quietButton}
          disabled={!isUsername(wanted) || wanted === current || save.isPending}
        >
          {save.isPending ? "Saving…" : "Save username"}
        </button>
      </div>
      {save.isSuccess && wanted === current && <p className={note}>Saved.</p>}
      {save.isError && <Problem error={save.error} />}
    </form>
  );
}

function Password() {
  const change = useMutation({ mutationFn: changePassword });
  return (
    <div>
      <p className={note}>You choose the new password on our sign-in provider's page.</p>
      <button
        type="button"
        className={`${quietButton} mt-2`}
        disabled={change.isPending}
        onClick={() => change.mutate()}
      >
        {change.isPending ? "Opening…" : "Change my password"}
      </button>
      {change.isError && <Problem error={change.error} />}
    </div>
  );
}

function AddSecondStep() {
  const add = useMutation({ mutationFn: addSecondStep });
  return (
    <div>
      <button
        type="button"
        className={`${quietButton} mt-3`}
        disabled={add.isPending}
        onClick={() => add.mutate()}
      >
        {add.isPending ? "Opening…" : "Add an authenticator app or security key"}
      </button>
      {add.isError && <Problem error={add.error} />}
    </div>
  );
}
