import { useMutation } from "@tanstack/react-query";
import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";
import { PHONE_CODE_MINUTES, type SmsReadiness, smsAgreement } from "../../shared/reminders.ts";
import {
  ApiError,
  confirmPhoneNumber,
  givePhoneNumber,
  type Reminders as Loaded,
  removePhoneNumber,
} from "../api.ts";
import { dangerButton, quietButton, SaveProblem, useSupport } from "../components/entry.tsx";

/*
 * Reminders by text message, on the Reminders page: the person's mobile number, the
 * code that proves the phone is theirs, and the switch.
 *
 * What this part keeps to:
 * - Giving a number, confirming it and removing it each act at once. They are not part
 *   of the page's Save, and they leave alone whatever else is being chosen on the page.
 * - Texts are switched on only by someone who has confirmed their number, has been
 *   shown what will be sent and has ticked the box. That tick is their consent, and the
 *   server records it when the page is saved.
 * - The number and the code go to the server in the body of a request and nowhere
 *   else. Nothing here puts them in an address or writes them down.
 * - A number and a code are not free writing, but a person can type anything into the
 *   two fields. What is in them when a button is pressed is read by the crisis word
 *   patterns, here in the browser, like writing anywhere else in the app.
 */

export const tickBox = "size-4 shrink-0 accent-brand";
export const notice = "rounded-lg bg-stone-100 p-3 text-sm dark:bg-stone-900";
const quiet = "text-sm text-stone-600 dark:text-stone-400";
const box =
  "rounded-lg border border-stone-300 bg-white px-3 py-1.5 dark:border-stone-700 dark:bg-stone-900";
const problemText = "text-sm text-red-700 dark:text-red-400";

/** "+17805550123" as people write it: 780-555-0123. Anything else is shown as it is. */
export function readableNumber(number: string): string {
  const parts = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(number);
  return parts ? `${parts[1]}-${parts[2]}-${parts[3]}` : number;
}

/**
 * Where reminders can be texted, with the number they come from and the mailing
 * address the agreement must show. Null until the number is confirmed, and when text
 * messages are not set up.
 */
export function textingTo(
  sms: SmsReadiness,
): { number: string; from: string; postalAddress: string } | null {
  return sms.state === "ready" &&
    sms.number !== null &&
    sms.from !== null &&
    sms.postalAddress !== null
    ? { number: sms.number, from: sms.from, postalAddress: sms.postalAddress }
    : null;
}

/**
 * True when a refusal says only what the page itself now says where the number's
 * standing is shown: that text messages are not available. Saying it again beside
 * that, in red, would be saying it twice.
 */
export function saidByThePage(error: unknown, sms: SmsReadiness): boolean {
  return (
    error instanceof ApiError && error.code === "sms_unavailable" && sms.state === "not_set_up"
  );
}

/** One thing a person does about their number. */
type Step =
  /** `again` is asking for a new code for the number already given. */
  | { kind: "number"; number: string; again: boolean }
  | { kind: "code"; code: string }
  | { kind: "remove" };

/** What the last step that worked did, and the number it left stored. */
interface Happened {
  what: "sent" | "sent_again" | "confirmed" | "removed";
  number: string | null;
}

/** The places focus is moved to. */
type Place = "status" | "number" | "code" | "problem" | "ask" | "remove" | "change";

/** Where on the page a step that failed is explained: beside what was pressed. */
type ProblemAt = "number" | "code" | "resend" | "remove" | "end";

const send = (step: Step): Promise<Loaded> =>
  step.kind === "number"
    ? givePhoneNumber(step.number)
    : step.kind === "code"
      ? confirmPhoneNumber(step.code)
      : removePhoneNumber();

/**
 * Where the number stands, and what the last step did. What a step did is said only
 * while it is still true of the number now stored.
 */
function headline(sms: SmsReadiness, textsOn: boolean, last: Happened | null): string | null {
  const number = sms.number === null ? null : readableNumber(sms.number);
  const happened = last !== null && last.number === sms.number ? last.what : null;
  if (sms.state === "not_set_up") {
    return happened === "removed"
      ? "Your number has been removed. Text message reminders are not available yet."
      : "Text message reminders are not available yet.";
  }
  if (number === null) {
    return happened === "removed"
      ? "Your number has been removed. Text message reminders are off."
      : null;
  }
  if (sms.state === "unconfirmed") {
    return happened === "sent"
      ? `We texted a code to ${number}.`
      : happened === "sent_again"
        ? `We texted a new code to ${number}. Any earlier code no longer works.`
        : `${number} has not been confirmed yet.`;
  }
  if (happened !== "confirmed") return `Your mobile number is ${number}.`;
  return textsOn
    ? `${number} is confirmed.`
    : `${number} is confirmed. To get reminders by text, switch them on below, then save.`;
}

/**
 * The steps a person takes with their number, and what the page shows of them.
 *
 * Kept apart from the part that draws them because the two forms these steps belong to
 * cannot be drawn inside the page's own form: a form inside a form is not allowed. The
 * page draws `forms` beside its own, and each field and button names the form it
 * belongs to. So pressing Enter in the number or the code does that step, and never
 * saves the page.
 */
export function usePhoneSteps(input: {
  sms: SmsReadiness;
  /** Whether text message reminders are on, as the server holds it. */
  textsOn: boolean;
  /**
   * True while anything from this page is on its way to the server. Shared with Save:
   * one press, one request, and never two kinds of change at once.
   */
  writing: RefObject<boolean>;
  /** Called with what the server now holds, after a step that worked. */
  onAnswer: (answer: Loaded) => void;
  /** Reads everything again, when the server holds something this page did not know. */
  readAgain: () => Promise<unknown>;
}) {
  const { sms, writing } = input;
  const numberForm = useId();
  const codeForm = useId();
  const [typed, setTyped] = useState("");
  const [code, setCode] = useState("");
  // The number that was stored when "use a different number" was pressed. The form
  // for a new one stays open only while that is still the number stored.
  const [changingFrom, setChangingFrom] = useState<string | null>(null);
  /** Whether "Remove this number?" is being asked. */
  const [asking, setAsking] = useState(false);
  const [happened, setHappened] = useState<Happened | null>(null);

  // The helplines, when what was typed into either field is worrying. Read when a
  // button is pressed, before anything is sent, so it does not depend on the answer.
  const { support, checkNow } = useSupport({ writing: [typed, code], cannotBeSent: false });

  const places = useRef<Partial<Record<Place, HTMLElement | null>>>({});
  const focusNext = useRef<Place | null>(null);
  const place = (name: Place) => (element: HTMLElement | null) => {
    // Taken off the page while it held focus. When it is drawn again somewhere else, as
    // a problem is once the page has read where things stand, focus follows it there.
    const was = places.current[name];
    if (element === null && was != null && was === document.activeElement) {
      focusNext.current ??= name;
    }
    places.current[name] = element;
  };

  const step = useMutation({
    mutationFn: send,
    onSuccess: (answer, done) => {
      input.onAnswer(answer);
      setHappened({
        what:
          done.kind === "number"
            ? done.again
              ? "sent_again"
              : "sent"
            : done.kind === "code"
              ? "confirmed"
              : "removed",
        number: answer.sms.number,
      });
      // Neither is wanted again: a code works once, and the number is now stored.
      setCode("");
      setTyped("");
      setChangingFrom(null);
      setAsking(false);
      focusNext.current = "status";
    },
    onError: (error, tried) => {
      focusNext.current = "problem";
      // No answer at all. The request may still have arrived and been acted on: a new
      // number stored and texts switched off, say, while the page goes on showing the
      // old one. Read everything again, so that the page shows where things stand.
      // And stop saying "we texted a code": if a new one was made, the one the person
      // holds has stopped working, and the page cannot tell.
      if (!(error instanceof ApiError)) {
        if (tried.kind === "number") setHappened(null);
        return input.readAgain();
      }
      // Something to put right in what was typed.
      if (error.status === 400) focusNext.current = tried.kind === "code" ? "code" : "number";
      // A text that could not be sent: the number is stored all the same, waiting for
      // a code, and any code texted earlier has stopped working. So "we texted a code"
      // is no longer the thing to say.
      // The same goes for any failure on the server, which can come after it has
      // stored the new code.
      if (error.status >= 500 && tried.kind === "number") setHappened(null);
      // The server holds something this page did not know (409), or failed (500 and
      // above), which it can do after it has stored what was asked. Read again.
      // Too many codes (429) is none of these: the server refused before it changed
      // anything. It is shown like any other refusal, and the button stays, because
      // only the server knows when it will next say yes.
      if (error.status === 409 || error.status >= 500) return input.readAgain();
    },
    onSettled: () => {
      writing.current = false;
    },
  });

  // The button that was pressed is often gone, or busy, by the time its step is done.
  // Focus moves to what the step led to, once the page has drawn it, so a keyboard is
  // not left nowhere and a screen reader reads the result.
  useEffect(() => {
    if (step.isPending || focusNext.current === null) return;
    // Whatever was meant is not on the page after all: the nearest thing that is.
    const next =
      places.current[focusNext.current] ?? places.current.problem ?? places.current.status;
    focusNext.current = null;
    if (next !== document.activeElement) next?.focus();
  });

  const setUp = sms.state !== "not_set_up";
  const formShown = setUp && (sms.number === null || changingFrom === sms.number);
  const codeShown = sms.state === "unconfirmed";

  // Beside what was pressed, when that is still on the page. The last place is
  // always there, so a problem is never left unsaid.
  let problem: { at: ProblemAt; error: unknown } | null = null;
  if (step.isError && step.variables !== undefined) {
    const { error, variables: tried } = step;
    if (!saidByThePage(error, sms)) {
      const at: ProblemAt =
        tried.kind === "code"
          ? codeShown
            ? "code"
            : "end"
          : tried.kind === "remove"
            ? sms.number !== null
              ? "remove"
              : "end"
            : formShown && !tried.again
              ? "number"
              : codeShown
                ? "resend"
                : "end";
      problem = { at, error };
    }
  }

  const begin = (next: Step) => {
    if (writing.current) return;
    writing.current = true;
    step.mutate(next);
  };
  /** A problem that was about something the person has now changed or put away. */
  const forget = (at: ProblemAt) => {
    if (problem?.at === at) step.reset();
  };

  const forms: ReactNode = (
    <>
      <form
        id={numberForm}
        onSubmit={(event) => {
          event.preventDefault();
          checkNow();
          begin({ kind: "number", number: typed, again: false });
        }}
      />
      <form
        id={codeForm}
        onSubmit={(event) => {
          event.preventDefault();
          checkNow();
          begin({ kind: "code", code });
        }}
      />
    </>
  );

  return {
    /** The two forms the steps belong to. Drawn outside the page's own form. */
    forms,
    numberForm,
    codeForm,
    place,
    headline: headline(sms, input.textsOn, happened),
    /** The helplines to show at the bottom of the page, or null. */
    support,
    /** Reads what is typed in the two fields now. For the page's own Save. */
    checkWriting: checkNow,
    typed,
    type: (next: string) => {
      setTyped(next);
      forget("number");
    },
    code,
    typeCode: (next: string) => {
      setCode(next);
      forget("code");
    },
    formShown,
    codeShown,
    asking,
    pending: step.isPending,
    /** The step on its way to the server, for the button that shows it is busy. */
    doing: step.isPending ? step.variables : undefined,
    problem,
    sendAgain: () => {
      if (sms.number !== null) begin({ kind: "number", number: sms.number, again: true });
    },
    openChange: () => {
      setChangingFrom(sms.number);
      focusNext.current = "number";
    },
    closeChange: () => {
      setChangingFrom(null);
      forget("number");
      focusNext.current = "change";
    },
    askRemove: () => {
      setAsking(true);
      focusNext.current = "ask";
    },
    cancelRemove: () => {
      setAsking(false);
      forget("remove");
      focusNext.current = "remove";
    },
    remove: () => begin({ kind: "remove" }),
  };
}

export type PhoneSteps = ReturnType<typeof usePhoneSteps>;

/** Why a step did not work, in the server's own words when it gave any. */
/**
 * Whether the problem is with what was typed in this field, which is the only time
 * the field itself is marked as wrong. "Too many codes" or a fault on the server is
 * said beside the field, but the number in it may be perfectly good.
 */
function mistyped(
  problem: { at: ProblemAt; error: unknown } | null,
  field: "number" | "code",
): boolean {
  return problem?.at === field && problem.error instanceof ApiError && problem.error.status === 400;
}

function StepProblem({ error }: { error: unknown }) {
  if (error instanceof ApiError) return <SaveProblem error={error} />;
  // Not "nothing has changed": a request that got no answer may still have arrived.
  return (
    <p role="alert" className={problemText}>
      We couldn't reach Kindred Coach. Check your connection and try again.
    </p>
  );
}

function stoppedNotice(stopped: "reply" | "undeliverable", sms: SmsReadiness): string {
  const number = sms.number === null ? null : readableNumber(sms.number);
  if (stopped === "undeliverable") {
    return `We could not deliver texts to ${number ?? "your number"}, so text message reminders were switched off. Check that the number is right, or give a different one.`;
  }
  const from = sms.from === null ? "the number our texts come from" : readableNumber(sms.from);
  return `Text message reminders were switched off because ${number ?? "your phone"} replied STOP, and our texts to that phone are now blocked. To get them again, first text START to ${from} from that phone. ${
    sms.confirmed
      ? "Then switch them back on here."
      : "Then confirm the number and switch them back on here."
  }`;
}

/** The "By text message" part of the Reminders page. */
export function TextMessages(props: {
  loaded: Loaded;
  steps: PhoneSteps;
  /** The switch as it stands on the page. */
  on: boolean;
  /** Whether saving the page now would switch texts on, which needs agreement. */
  switchingOn: boolean;
  /** Whether the box is ticked for the wording shown now, which names the number. */
  agreed: boolean;
  onSwitch: (on: boolean) => void;
  onAgree: (agreed: boolean) => void;
  /** Why the last Save was refused, when the reason is about text messages. */
  saveProblem: unknown;
}) {
  const { steps } = props;
  const { settings, sms } = props.loaded;
  const numberId = useId();
  const numberHintId = useId();
  const codeId = useId();
  const codeHintId = useId();
  const problemId = useId();
  const statusId = useId();

  const setUp = sms.state !== "not_set_up";
  const number = sms.number === null ? null : readableNumber(sms.number);
  const textTo = textingTo(sms);

  /** Drawn where the step that failed was pressed. Focus is moved to it. */
  const problemAt = (at: ProblemAt) =>
    steps.problem?.at === at && (
      <div id={problemId} ref={steps.place("problem")} tabIndex={-1} className="mt-2 outline-none">
        <StepProblem error={steps.problem.error} />
      </div>
    );
  const described = (...ids: (string | false)[]) => ids.filter(Boolean).join(" ") || undefined;

  return (
    <section>
      <h2 className="text-lg font-semibold">By text message</h2>
      {setUp && <p className={`${quiet} mt-1`}>Reminder texts never contain anything you wrote.</p>}
      {setUp && settings.sms.stopped !== null && (
        <p role="note" className={`${notice} mt-3`}>
          {stoppedNotice(settings.sms.stopped, sms)}
        </p>
      )}

      {/* Where the number stands, and what the last step did. Focus moves here after
          each step that works. */}
      <div
        id={statusId}
        ref={steps.place("status")}
        tabIndex={-1}
        role="status"
        className="outline-none"
      >
        {steps.headline !== null && <p className="mt-3">{steps.headline}</p>}
      </div>
      {!setUp && number !== null && <p className="mt-1">Your mobile number is {number}.</p>}

      {steps.codeShown && (
        <div className="mt-3">
          <label htmlFor={codeId} className="block font-medium">
            Code from the text
          </label>
          <p id={codeHintId} className={`${quiet} mt-1`}>
            Enter the 6 digits from the text. A code works for {PHONE_CODE_MINUTES} minutes. After
            that, ask for a new one.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input
              id={codeId}
              ref={steps.place("code")}
              form={steps.codeForm}
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={steps.code}
              onChange={(event) => steps.typeCode(event.target.value)}
              aria-invalid={mistyped(steps.problem, "code")}
              aria-describedby={described(codeHintId, steps.problem?.at === "code" && problemId)}
              className={`${box} w-32`}
            />
            <button
              type="submit"
              form={steps.codeForm}
              className={quietButton}
              disabled={steps.pending}
            >
              {steps.doing?.kind === "code" ? "Confirming…" : "Confirm"}
            </button>
          </div>
          {problemAt("code")}
          {/* Always here, and not only after a failure. The server answers the same
              whether the text went or that phone cannot be sent one, so that nobody
              can find out about a phone that is not theirs. */}
          <p className={`${quiet} mt-2`}>
            If no text arrives, check that {number} is a mobile number and is right. If it is not,
            use a different number. If that phone has ever replied STOP to our texts, text START to{" "}
            {sms.from === null ? "the number our texts come from" : readableNumber(sms.from)} from
            it, then ask for a new code.
          </p>
        </div>
      )}

      {number !== null && (
        <div className="mt-3 flex flex-wrap gap-2">
          {steps.codeShown && (
            <button
              type="button"
              className={quietButton}
              disabled={steps.pending}
              onClick={steps.sendAgain}
            >
              {steps.doing?.kind === "number" && steps.doing.again ? "Sending…" : "Send a new code"}
            </button>
          )}
          {setUp && !steps.formShown && (
            <button
              type="button"
              ref={steps.place("change")}
              className={quietButton}
              onClick={steps.openChange}
            >
              {steps.codeShown ? "Use a different number" : "Change number"}
            </button>
          )}
          {!steps.asking && (
            <button
              type="button"
              ref={steps.place("remove")}
              className={quietButton}
              onClick={steps.askRemove}
            >
              Remove this number
            </button>
          )}
        </div>
      )}
      {problemAt("resend")}

      {steps.formShown && (
        <div className="mt-3">
          <label htmlFor={numberId} className="block font-medium">
            {number === null ? "Mobile number" : "New mobile number"}
          </label>
          <p id={numberHintId} className={`${quiet} mt-1`}>
            A Canadian or US mobile number. We will text a code to it, to check that the phone is
            yours. Message and data rates may apply.
            {number !== null &&
              ` Pressing the button replaces ${number} at once.${
                settings.sms.on
                  ? " Text message reminders are switched off until you confirm the new number and switch them on again."
                  : ""
              }`}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input
              id={numberId}
              ref={steps.place("number")}
              form={steps.numberForm}
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              value={steps.typed}
              onChange={(event) => steps.type(event.target.value)}
              aria-invalid={mistyped(steps.problem, "number")}
              aria-describedby={described(
                numberHintId,
                steps.problem?.at === "number" && problemId,
              )}
              className={`${box} w-48`}
            />
            <button
              type="submit"
              form={steps.numberForm}
              className={quietButton}
              disabled={steps.pending}
            >
              {steps.doing?.kind === "number" && !steps.doing.again ? "Sending…" : "Text me a code"}
            </button>
            {number !== null && (
              <button type="button" className={quietButton} onClick={steps.closeChange}>
                Cancel
              </button>
            )}
          </div>
          {problemAt("number")}
        </div>
      )}

      {steps.asking && number !== null && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          {/* The button that asked is gone. Focus moves to the question. */}
          <span ref={steps.place("ask")} tabIndex={-1} className="outline-none">
            Remove {number}?{settings.sms.on && " Text message reminders will be switched off."}
          </span>
          <button
            type="button"
            className={dangerButton}
            disabled={steps.pending}
            onClick={steps.remove}
          >
            {steps.doing?.kind === "remove" ? "Removing…" : "Remove"}
          </button>
          <button type="button" className={quietButton} onClick={steps.cancelRemove}>
            Cancel
          </button>
        </div>
      )}
      {problemAt("remove")}
      {problemAt("end")}

      {/* Texts cannot be asked for until the number is confirmed, unless they are on
          already: someone whose texts can no longer be sent must still be able to
          switch them off. */}
      {(sms.state === "ready" || settings.sms.on) && (
        <label className="mt-4 flex items-center gap-3 font-medium">
          <input
            type="checkbox"
            className={tickBox}
            checked={props.on}
            disabled={textTo === null && !props.on}
            aria-describedby={setUp ? undefined : statusId}
            onChange={(event) => props.onSwitch(event.target.checked)}
          />
          <span>{number === null ? "Text me" : `Text me at ${number}`}</span>
        </label>
      )}
      {props.switchingOn && textTo !== null && (
        <div className="mt-3 space-y-2 rounded-lg border border-stone-300 p-4 text-sm dark:border-stone-700">
          {smsAgreement(
            readableNumber(textTo.number),
            readableNumber(textTo.from),
            textTo.postalAddress,
          ).map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
          <label className="flex items-start gap-3 pt-1 font-medium">
            <input
              type="checkbox"
              className={`${tickBox} mt-0.5`}
              checked={props.agreed}
              onChange={(event) => props.onAgree(event.target.checked)}
            />
            <span>I agree to get these texts</span>
          </label>
        </div>
      )}
      {props.saveProblem != null && !saidByThePage(props.saveProblem, sms) && (
        <div className="mt-3">
          <SaveProblem error={props.saveProblem} />
        </div>
      )}
    </section>
  );
}
