import { Link, useSearchParams } from "react-router";
import { signInUrl } from "../api.ts";

export function SignIn() {
  const [params] = useSearchParams();
  const outcome = params.get("signin");

  return (
    <main className="flex min-h-dvh items-center justify-center px-4">
      <div className="card w-full max-w-sm px-6 py-10 text-center sm:px-8">
        <img src="/icon.svg" alt="" className="mx-auto size-20 drop-shadow-md" />
        <h1 className="mt-5 text-3xl">Kindred Coach</h1>
        <p className="mt-2 text-stone-600 dark:text-stone-400">
          A supportive AI coach for everyday wellbeing.
        </p>
        {outcome === "failed" && (
          <p role="alert" className="mt-4 text-sm text-red-700 dark:text-red-400">
            Sign-in didn't finish. Please try again.
          </p>
        )}
        {outcome === "closing" && (
          <p role="alert" className="mt-4 text-sm text-red-700 dark:text-red-400">
            This account is still being deleted. You can create a new one once that has finished,
            usually within the hour.
          </p>
        )}
        {/* A plain link on purpose: sign-in is handled by the server, not by the page router. */}
        <a
          href={signInUrl()}
          className="mt-8 inline-block w-full rounded-full bg-brand px-5 py-2.5 font-medium text-white shadow-sm shadow-brand/30 hover:bg-brand-strong"
        >
          Sign in or create an account
        </a>
        <p className="mt-6 text-sm text-stone-500">
          <Link to="/terms" className="underline">
            Terms of Use
          </Link>
          {" · "}
          <Link to="/privacy" className="underline">
            Privacy Policy
          </Link>
        </p>
      </div>
    </main>
  );
}
