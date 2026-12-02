import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { isServedRegion, REGIONS, regionName } from "../../shared/regions.ts";
import { ApiError, giveConsent, type Profile, signOut } from "../api.ts";
import { DeleteAccount, DownloadMyData } from "../components/data-controls.tsx";
import { meQueryKey } from "../session.ts";

/**
 * The first screen after sign-in, and the only one until it is completed. It says
 * what is collected, why, who handles it and what could go wrong, before anything
 * about the person's health is asked for; then records their age confirmation and
 * agreement. It appears again whenever the terms change or agreement is withdrawn.
 */
export function Welcome({ profile }: { profile: Profile }) {
  const queryClient = useQueryClient();
  const regionId = useId();
  const [region, setRegion] = useState(profile.region ?? "");
  const [adult, setAdult] = useState(false);
  const [terms, setTerms] = useState(false);
  const [health, setHealth] = useState(false);

  const agree = useMutation({
    mutationFn: () => giveConsent(region),
    onSuccess: (user) => queryClient.setQueryData(meQueryKey, user),
  });
  const logout = useMutation({ mutationFn: signOut });

  const unavailable = region !== "" && !isServedRegion(region);
  const returning = profile.region !== null;

  return (
    <main className="mx-auto max-w-xl px-4 py-10">
      <img src="/icon.svg" alt="" className="size-12" />
      <h1 className="mt-4 text-3xl">
        {returning ? "Please review before you continue" : "Before you start"}
      </h1>
      <p className="mt-2 text-stone-600 dark:text-stone-400">
        {returning
          ? "Our terms have changed, or you withdrew your agreement. Nothing more is collected until you agree again."
          : "Kindred Coach is for adults in Canada. Here is what you are agreeing to, in plain words."}
      </p>

      <form
        className="mt-6"
        onSubmit={(event) => {
          event.preventDefault();
          if (!unavailable) agree.mutate();
        }}
      >
        <label htmlFor={regionId} className="block font-medium">
          Where do you live?
        </label>
        <select
          id={regionId}
          required
          value={region}
          onChange={(event) => setRegion(event.target.value)}
          className="mt-1 w-full rounded-lg border border-stone-300 bg-stone-50 px-3 py-2 dark:border-stone-700 dark:bg-stone-900"
        >
          <option value="">Choose a province or territory</option>
          {REGIONS.map((r) => (
            <option key={r.code} value={r.code}>
              {r.name}
            </option>
          ))}
        </select>

        {unavailable ? (
          <div role="status" className="mt-6 card p-5">
            <p className="font-medium">
              Kindred Coach isn't available{" "}
              {region === "OUTSIDE_CA" ? "outside Canada" : `in ${regionName(region)}`} yet.
            </p>
            <p className="mt-1 text-sm text-stone-600 dark:text-stone-400">
              Nothing further has been saved. You can delete what we hold about you now, or sign out
              and come back when we open there.
            </p>
          </div>
        ) : (
          <>
            <KeyPoints />
            <fieldset className="mt-6 space-y-3">
              <legend className="font-medium">Please confirm each of these</legend>
              <Check checked={adult} onChange={setAdult}>
                I am 18 or older.
              </Check>
              <Check checked={terms} onChange={setTerms}>
                I agree to the <NewTab href="/terms">Terms of Use</NewTab>, including that Kindred
                Coach is not medical care and not for emergencies.
              </Check>
              <Check checked={health} onChange={setHealth}>
                I agree to Kindred Coach collecting and using the information I give it, including
                information about my health, as described in the{" "}
                <NewTab href="/privacy">Privacy Policy</NewTab>, including its handling outside
                Canada.
              </Check>
            </fieldset>

            {agree.isError && (
              <p role="alert" className="mt-4 text-sm text-red-700 dark:text-red-400">
                {agree.error instanceof ApiError
                  ? agree.error.message
                  : "We couldn't reach Kindred Coach. Check your connection and try again."}
              </p>
            )}
            <button
              type="submit"
              disabled={agree.isPending}
              className="mt-6 w-full rounded-full bg-brand px-5 py-2.5 font-medium text-white shadow-sm shadow-brand/30 hover:bg-brand-strong disabled:opacity-60"
            >
              {agree.isPending ? "Saving…" : "Agree and continue"}
            </button>
          </>
        )}
      </form>

      <section className="mt-10 border-t border-stone-200 pt-6 dark:border-stone-800">
        <h2 className="text-sm font-medium text-stone-600 dark:text-stone-400">
          Not ready, or changed your mind?
        </h2>
        <div className="mt-3 flex flex-wrap items-start gap-2">
          <button
            type="button"
            onClick={() => logout.mutate()}
            disabled={logout.isPending}
            className="rounded-full border border-stone-300 bg-white/70 px-3.5 py-1.5 text-sm font-medium text-stone-700 shadow-sm shadow-stone-900/5 hover:bg-stone-100 disabled:opacity-60 dark:border-stone-700 dark:bg-stone-900/60 dark:text-stone-200 dark:hover:bg-stone-800"
          >
            {logout.isPending ? "Signing out…" : "Sign out"}
          </button>
          <DownloadMyData />
          <DeleteAccount />
        </div>
        {logout.isError && (
          <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-400">
            Couldn't sign you out. Please try again.
          </p>
        )}
      </section>
    </main>
  );
}

/** The four things a person must be told up front: what, why, who else, and the risk. */
function KeyPoints() {
  return (
    <dl className="mt-6 space-y-4 rounded-lg bg-stone-100 p-4 text-sm dark:bg-stone-900">
      <Point title="What we collect">
        Your email address from sign-in, the province or territory you live in, and whatever you
        choose to tell Kindred Coach, in conversations with the coach and in your daily check-ins,
        which may include details about your health and wellbeing. A mobile number, only if you ask
        for reminders by text message.
      </Point>
      <Point title="Why">
        To run your account and provide the coaching features. It is never sold and never used for
        advertising. Reminders are off unless you switch them on. They go to your email address, or
        by text message to that mobile number, and never include anything you wrote.
      </Point>
      <Point title="Who else handles it">
        The companies that run the app for us: sign-in, hosting, the database, and the AI model that
        writes the coach's replies. The hosting company also sends any reminder emails. If you ask
        for reminders by text message, a messaging company, Telnyx, and your mobile carrier get your
        number and the words of each text. The database is in Canada. What you write to the coach is
        sent to the AI company in the United States to produce each reply; your check-ins are not.
        These companies are based in the United States or may handle your information there, and
        courts and government authorities there can lawfully demand access.
      </Point>
      <Point title="What could go wrong">
        No online service can promise perfect security. If there were a breach, what you have
        written here could be seen by others. We keep only what the service needs, and you can
        download or delete everything at any time.
      </Point>
    </dl>
  );
}

function Point({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="font-medium">{title}</dt>
      <dd className="mt-0.5 text-stone-700 dark:text-stone-300">{children}</dd>
    </div>
  );
}

function Check({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <label className="flex items-start gap-3">
      <input
        type="checkbox"
        required
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-1 size-4 accent-brand"
      />
      <span>{children}</span>
    </label>
  );
}

/** Opens in a new tab so the half-filled form is not lost. */
function NewTab({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-brand underline dark:text-brand-soft"
    >
      {children}
    </a>
  );
}
