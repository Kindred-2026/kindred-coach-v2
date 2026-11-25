import { useProfile } from "../session.ts";

export function Home() {
  const profile = useProfile();
  const name = profile.displayName ?? profile.email ?? "there";

  return (
    <section>
      <h1 className="text-2xl font-semibold">Hello, {name}</h1>
      <p className="mt-2 text-stone-600 dark:text-stone-400">
        You're signed in. The coach, check-ins and reminders will appear here as they are built.
      </p>
    </section>
  );
}
