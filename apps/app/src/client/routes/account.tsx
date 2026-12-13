import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { CONSENT_VERSION } from "../../shared/legal.ts";
import { regionName } from "../../shared/regions.ts";
import { withdrawConsent } from "../api.ts";
import { DeleteAccount, DownloadMyData } from "../components/data-controls.tsx";
import { quietButton } from "../components/entry.tsx";
import { SignInSettings } from "../components/sign-in-settings.tsx";
import { meQueryKey, useProfile } from "../session.ts";

/** Where a person sees what is held about them and takes it away or removes it. */
export function Account() {
  const profile = useProfile();

  return (
    <div className="space-y-10">
      <section>
        <h1 className="text-3xl">Your account</h1>
        <dl className="mt-4 grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 text-sm">
          <dt className="text-stone-500">Email</dt>
          <dd>{profile.email ?? "Not provided"}</dd>
          <dt className="text-stone-500">Lives in</dt>
          <dd>{regionName(profile.region) ?? "Not provided"}</dd>
        </dl>
      </section>

      <section>
        <h2 className="text-lg font-semibold">How you sign in</h2>
        <div className="mt-3">
          <SignInSettings />
        </div>
      </section>

      <section>
        <h2 className="text-lg font-semibold">Reminders</h2>
        <p className="mt-1 text-sm text-stone-600 dark:text-stone-400">
          A nudge at a time you choose, on days you have not done a check-in yet.
        </p>
        <div className="mt-3">
          <Link to="/reminders" className={`${quietButton} inline-block`}>
            Choose your reminders
          </Link>
        </div>
      </section>

      <section>
        <h2 className="text-lg font-semibold">Your data</h2>
        <p className="mt-1 text-sm text-stone-600 dark:text-stone-400">
          A file with everything Kindred Coach holds about you.
        </p>
        <div className="mt-3">
          <DownloadMyData />
        </div>
      </section>

      <section>
        <h2 className="text-lg font-semibold">Your agreement</h2>
        <p className="mt-1 text-sm text-stone-600 dark:text-stone-400">
          You agreed to the{" "}
          <Link to="/terms" className="underline">
            Terms of Use
          </Link>{" "}
          and{" "}
          <Link to="/privacy" className="underline">
            Privacy Policy
          </Link>{" "}
          (version {CONSENT_VERSION}).
        </p>
        <div className="mt-3">
          <WithdrawAgreement />
        </div>
      </section>

      <section>
        <h2 className="text-lg font-semibold">Delete your account</h2>
        <div className="mt-3 flex">
          <DeleteAccount />
        </div>
      </section>
    </div>
  );
}

function WithdrawAgreement() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const withdraw = useMutation({
    mutationFn: withdrawConsent,
    // The app then shows the agreement screen, because the profile says so.
    onSuccess: (user) => queryClient.setQueryData(meQueryKey, user),
  });
  const quiet =
    "rounded-full border border-stone-300 bg-white/70 px-3.5 py-1.5 text-sm font-medium text-stone-700 shadow-sm shadow-stone-900/5 hover:bg-stone-100 disabled:opacity-60 dark:border-stone-700 dark:bg-stone-900/60 dark:text-stone-200 dark:hover:bg-stone-800";

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={quiet}>
        Withdraw my agreement
      </button>
    );
  }

  return (
    <div className="card p-5">
      <p className="text-sm">
        Withdrawing closes the app to you until you agree again. What you have saved stays in your
        account until you delete it.
      </p>
      {withdraw.isError && (
        <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-400">
          That didn't work. Please try again.
        </p>
      )}
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          onClick={() => withdraw.mutate()}
          disabled={withdraw.isPending}
          className={quiet}
        >
          {withdraw.isPending ? "Withdrawing…" : "Withdraw"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className={quiet}>
          Cancel
        </button>
      </div>
    </div>
  );
}
