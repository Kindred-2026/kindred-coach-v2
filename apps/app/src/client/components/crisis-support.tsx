import { CRISIS_RESOURCES } from "../../shared/crisis.ts";

const contactButton =
  "rounded-lg border border-stone-400 bg-white px-3 py-1.5 text-sm font-medium text-stone-900 hover:bg-stone-100 dark:border-stone-600 dark:bg-stone-900 dark:text-stone-100 dark:hover:bg-stone-800";

/**
 * The app's fixed crisis message, with each helpline as something to tap. The words
 * come from the stored message and the helplines from the one shared list, so this
 * can never say something different from what was saved.
 */
export function CrisisSupport({ text }: { text: string }) {
  return (
    <section
      aria-label="Crisis support"
      className="rounded-lg border-2 border-amber-500 bg-amber-50 p-4 text-stone-900 dark:bg-amber-950 dark:text-amber-50"
    >
      <p className="whitespace-pre-line">{text}</p>
      <ul className="mt-4 space-y-3">
        {CRISIS_RESOURCES.map((resource) => (
          <li key={resource.id}>
            <p className="font-medium">{resource.name}</p>
            <p className="text-sm">{resource.description}</p>
            <div className="mt-1.5 flex flex-wrap gap-2">
              {resource.contacts.map((contact) => (
                <a
                  key={contact.href}
                  href={contact.href}
                  className={contactButton}
                  {...(contact.href.startsWith("https:")
                    ? { target: "_blank", rel: "noreferrer" }
                    : {})}
                >
                  {contact.label}
                </a>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

const linkFor = (id: string) =>
  CRISIS_RESOURCES.find((resource) => resource.id === id)?.contacts[0]?.href;

/**
 * Always on screen, whatever else is happening: under the chat, and under every
 * check-in screen, where it also says that nobody is reading along.
 */
export function AlwaysThere({ on = "coach" }: { on?: "coach" | "check-ins" }) {
  return (
    <p className="mt-2 text-center text-xs text-stone-500 dark:text-stone-400">
      {on === "coach"
        ? "Kindred is an AI, not medical care or an emergency service."
        : "Kindred Coach is not medical care or an emergency service, and nobody reads your check-ins as you write them."}{" "}
      In immediate danger,{" "}
      <a href={linkFor("emergency")} className="underline">
        call 911
      </a>
      . Thinking about suicide,{" "}
      <a href={linkFor("988")} className="underline">
        call or text 9-8-8
      </a>
      .
    </p>
  );
}
