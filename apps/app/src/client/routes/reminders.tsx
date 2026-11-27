import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { Link } from "react-router";
import {
  EMAIL_AGREEMENT_VERSION,
  type EmailReadiness,
  emailAgreement,
  REMINDER_KINDS,
  REMINDER_LABELS,
  type ReminderChannel,
  type ReminderKind,
  type ReminderSettings,
  type ReminderTime,
  SMS_AGREEMENT_VERSION,
} from "../../shared/reminders.ts";
import { isClockTime, isTimeZone } from "../../shared/zone-time.ts";
import { ApiError, fetchReminders, type Reminders as Loaded, saveReminders } from "../api.ts";
import {
  Loading,
  LoadProblem,
  mainButton,
  quietButton,
  SaveProblem,
  Support,
} from "../components/entry.tsx";
import {
  notice,
  saidByThePage,
  TextMessages,
  textingTo,
  tickBox,
  usePhoneSteps,
} from "./reminder-texts.tsx";

/*
 * Where a person chooses their reminders: a time for the morning check-in, a time for
 * the evening reflection, and whether they are sent by email, by text message or both.
 * The text message part is in `reminder-texts.tsx`.
 *
 * What this page keeps to:
 * - Email is switched on only by someone who has been shown what will be sent and has
 *   ticked the box. That tick is their consent, and the server records it. Text
 *   messages are the same, with their own wording and their own tick.
 * - The time zone never changes behind anyone's back. A person who travels is told
 *   their device is somewhere else and chooses whether the reminders move with them.
 * - The only things typed here are a phone number and a code. A person can still type
 *   anything into them, so the crisis word patterns read them when a button is pressed,
 *   and the helplines are shown at the bottom of the page.
 */

export const remindersKey = ["reminders"] as const;

/** Read from the server every time the page is opened, like a check-in form. */
const useReminders = () =>
  useQuery({
    queryKey: remindersKey,
    queryFn: fetchReminders,
    // Email and texts can be switched off from outside this page: by the link in a
    // reminder, by a reply of STOP, or by us when the address or the number stops
    // working. The form must start from what is true now.
    staleTime: 0,
    gcTime: 0,
    // Not read again under a half-changed form just because the connection came back.
    refetchOnReconnect: false,
  });

export function Reminders() {
  const reminders = useReminders();

  return (
    <div className="mx-auto max-w-xl">
      <Link to="/account" className="text-sm text-stone-600 underline dark:text-stone-400">
        Back to Account
      </Link>
      <h1 className="mt-3 text-2xl font-semibold">Reminders</h1>
      <p className="mt-1 text-stone-600 dark:text-stone-400">
        A nudge at a time you choose, on days you have not done that check-in yet.
      </p>
      <div className="mt-6">
        {reminders.data !== undefined ? (
          <ReminderForm loaded={reminders.data} />
        ) : reminders.isError ? (
          <LoadProblem
            what="your reminders"
            error={reminders.error}
            onRetry={() => void reminders.refetch()}
          />
        ) : (
          <Loading />
        )}
      </div>
    </div>
  );
}

/**
 * The zone this device keeps its clock in. "UTC" is for a browser that cannot say, or
 * that gives a name the server would not know: a save with it could never succeed.
 */
function deviceZone(): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return zone && isTimeZone(zone) ? zone : "UTC";
}

/** "Toronto time": a zone by the place it is named for. */
function placeTime(zone: string): string {
  const place = zone.slice(zone.lastIndexOf("/") + 1).replaceAll("_", " ");
  return `${place} time`;
}

/** "Toronto time (America/Toronto)": the place in plain words, then the zone's own name. */
const zoneName = (zone: string) =>
  zone.includes("/") ? `${placeTime(zone)} (${zone})` : placeTime(zone);

const WHY_NO_EMAIL: Record<Exclude<EmailReadiness["state"], "ready">, string> = {
  no_address: "Your account has no email address, so reminders cannot be emailed to you.",
  unconfirmed:
    "Your email address has not been confirmed yet. Confirm it using the message we sent when you signed up, then sign out and sign in again.",
  not_set_up: "Email reminders are not available yet.",
};

function stoppedNotice(
  stopped: NonNullable<ReminderSettings["email"]["stopped"]>,
  address: string | null,
): string {
  return stopped === "link"
    ? "Email reminders were switched off using the link in an email. You can switch them back on here."
    : `We could not deliver email to ${address ?? "your address"}, so email reminders were switched off. If that address is working again, you can switch them back on.`;
}

const ROUTE_HEADINGS: Record<ReminderChannel, string> = {
  email: "By email",
  sms: "By text message",
};

/** The route each of the server's refusals of a save is about, by its code. */
const REFUSED_ABOUT: Record<string, ReminderChannel> = {
  email_unavailable: "email",
  agreement_needed: "email",
  sms_unavailable: "sms",
  sms_agreement_needed: "sms",
  sms_number_changed: "sms",
};

/** The refusal that asks for agreement to each route's wording. */
const AGREEMENT_NEEDED: Record<ReminderChannel, string> = {
  email: "agreement_needed",
  sms: "sms_agreement_needed",
};

/**
 * Which of the two routes a save was refused about, when it was about one. The reason
 * is then shown under that route's heading. Told by the code alone: the words are for
 * the person, and may change.
 */
function routeRefused(error: unknown): ReminderChannel | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  return REFUSED_ABOUT[error.code] ?? null;
}

function ReminderForm({ loaded }: { loaded: Loaded }) {
  const { settings, email, sms } = loaded;
  const queryClient = useQueryClient();
  const whyNotId = useId();

  // Set once, when the form first appears, and afterwards only by the person or by a
  // save. The settings being read again must not replace what is being chosen.
  const [times, setTimes] = useState<Record<ReminderKind, ReminderTime>>({
    morning: settings.morning,
    evening: settings.evening,
  });
  const [emailWanted, setEmailWanted] = useState(settings.email.on);
  const [agreed, setAgreed] = useState(false);
  const [smsWanted, setSmsWanted] = useState(settings.sms.on);
  // The number the box for text messages was ticked for. The wording agreed to names
  // the number, so a tick stands only while that is still the number confirmed: if
  // the page learns that it has changed, the box is no longer ticked.
  const [smsAgreedFor, setSmsAgreedFor] = useState<string | null>(null);
  const [device] = useState(deviceZone);
  // The zone that will be sent. It starts as the saved one, and moves only when chosen.
  const [zone, setZone] = useState(settings.timeZone ?? device);
  /** Why pressing Save sent nothing. */
  const [refused, setRefused] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // The wording this page shows for one route is older than the one the server asks
  // people to agree to.
  const [wordingChanged, setWordingChanged] = useState<ReminderChannel | null>(null);
  // One press, one request: a second press can land before the page has drawn Save as
  // busy. The steps for a phone number share it, so that a save and a step never cross.
  const writing = useRef(false);
  const zoneLines = useRef<HTMLDivElement>(null);

  // Where reminders can be emailed, and the mailing address the agreement must show.
  const sendTo =
    email.state === "ready" && email.address !== null && email.postalAddress !== null
      ? { address: email.address, postalAddress: email.postalAddress }
      : null;
  // Email cannot be asked for when it cannot be sent, unless it is on already: someone
  // whose address has stopped being usable must still be able to switch it off.
  const emailOn = emailWanted && (sendTo !== null || settings.email.on);
  // Going by what the server holds, never by what this page showed a minute ago.
  const switchingOn = emailOn && !settings.email.on;
  // The same for text messages, which need a confirmed number.
  const textTo = textingTo(sms);
  const smsOn = smsWanted && (textTo !== null || settings.sms.on);
  const smsSwitchingOn = smsOn && !settings.sms.on;
  const smsAgreed = textTo !== null && smsAgreedFor === textTo.number;

  const save = useMutation({
    mutationFn: saveReminders,
    onSuccess: (answer) => {
      queryClient.setQueryData(remindersKey, answer);
      // The page now shows exactly what is stored.
      setTimes({ morning: answer.settings.morning, evening: answer.settings.evening });
      setEmailWanted(answer.settings.email.on);
      setAgreed(false);
      setSmsWanted(answer.settings.sms.on);
      setSmsAgreedFor(null);
      setSaved(true);
    },
    onError: (error, sent) => {
      if (!(error instanceof ApiError) || error.status !== 409) return;
      // Agreement was sent and still refused: the wording has changed since this page
      // was loaded. Only a reload brings the new wording, so the tick is taken back.
      const route = routeRefused(error);
      if (
        route !== null &&
        error.code === AGREEMENT_NEEDED[route] &&
        sent[route].agreedTo !== undefined
      ) {
        if (route === "email") setAgreed(false);
        else setSmsAgreedFor(null);
        setWordingChanged(route);
        return;
      }
      // The number was changed somewhere else since the wording was shown here. The
      // tick was for wording that named the old one.
      if (error.code === "sms_number_changed") setSmsAgreedFor(null);
      // Otherwise the server holds something this page did not know: email was switched
      // off by a link meanwhile, say, or texts by a reply of STOP. Read the settings
      // again, so that the page shows it and asks for whatever is now needed.
      return queryClient.invalidateQueries({ queryKey: remindersKey });
    },
    onSettled: () => {
      writing.current = false;
    },
  });
  // A save refused about one route is explained under that route's heading.
  const routeProblem = save.isError && wordingChanged === null ? routeRefused(save.error) : null;

  const phone = usePhoneSteps({
    sms,
    textsOn: settings.sms.on,
    writing,
    onAnswer: (answer) => {
      queryClient.setQueryData(remindersKey, answer);
      // Only what the step changed is taken from the answer: the times, the zone and
      // the email switch stay as they are being chosen. Giving or removing a number
      // switches texts off on the server, and a number just confirmed has them off.
      setSmsWanted(answer.settings.sms.on);
      setSmsAgreedFor(null);
      setRefused(null);
      // What a save was refused for about text messages has just been changed.
      if (routeProblem === "sms") save.reset();
    },
    readAgain: () => queryClient.invalidateQueries({ queryKey: remindersKey }),
  });

  const changed = () => {
    setSaved(false);
    setRefused(null);
  };
  const setTime = (kind: ReminderKind, next: ReminderTime) => {
    setTimes((now) => ({ ...now, [kind]: next }));
    changed();
  };
  const chooseZone = (next: string) => {
    setZone(next);
    changed();
    // The button just pressed is about to go. Focus moves to the lines that changed,
    // so a keyboard is not left nowhere and a screen reader reads the new zone.
    zoneLines.current?.focus();
  };

  const refuse = (why: string) => {
    setRefused(why);
    // A problem from an earlier try is no longer the thing to read.
    save.reset();
  };

  const anyOn = REMINDER_KINDS.some((kind) => times[kind].on);
  // The zone the reminders are stored in, when a different one has been chosen here.
  const storedZone =
    settings.timeZone !== null && settings.timeZone !== zone ? settings.timeZone : null;

  // What nothing can be sent without, in words: email, or texts where they are offered.
  const canText = sms.state !== "not_set_up";

  return (
    <>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          // Before anything else, so that it does not depend on what is then saved or
          // refused: something typed where the number goes is never sent by Save.
          phone.checkWriting();
          if (writing.current) return;
          setSaved(false);
          const noTime = REMINDER_KINDS.find(
            (kind) => times[kind].on && !isClockTime(times[kind].at),
          );
          if (noTime !== undefined) {
            refuse(
              `Choose a time for the ${REMINDER_LABELS[noTime].toLowerCase()}, or switch it off. Nothing has been saved.`,
            );
            return;
          }
          if (switchingOn && !agreed) {
            refuse(
              "Tick the box to agree to get these emails, or switch email off. Nothing has been saved.",
            );
            return;
          }
          if (smsSwitchingOn && !smsAgreed) {
            refuse(
              "Tick the box to agree to get these texts, or switch text messages off. Nothing has been saved.",
            );
            return;
          }
          setRefused(null);
          // What an earlier save was told is no longer the thing to read.
          setWordingChanged(null);
          writing.current = true;
          // A reminder that is off, with its time box emptied, keeps the time it had.
          const time = (kind: ReminderKind): ReminderTime => ({
            on: times[kind].on,
            at: isClockTime(times[kind].at) ? times[kind].at : settings[kind].at,
          });
          save.mutate({
            timeZone: zone,
            morning: time("morning"),
            evening: time("evening"),
            // Agreement is sent only at the moment email is switched on, with the version
            // of the wording that was on the screen when the box was ticked.
            email: switchingOn ? { on: true, agreedTo: EMAIL_AGREEMENT_VERSION } : { on: emailOn },
            // Always sent, so that every save says what it means for text messages. The
            // same rule for agreement, with the text message wording, and with the
            // number that wording named: the server refuses if that is no longer the
            // number confirmed.
            sms:
              smsSwitchingOn && textTo !== null
                ? { on: true, agreedTo: SMS_AGREEMENT_VERSION, number: textTo.number }
                : { on: smsOn },
          });
        }}
      >
        {/* Not while it is being saved: what was changed then would not be in what was sent. */}
        <fieldset disabled={save.isPending} className="min-w-0 space-y-8">
          <section>
            <div className="space-y-3">
              {REMINDER_KINDS.map((kind) => (
                <ReminderRow
                  key={kind}
                  kind={kind}
                  value={times[kind]}
                  onChange={(next) => setTime(kind, next)}
                />
              ))}
            </div>

            <div
              ref={zoneLines}
              tabIndex={-1}
              role="status"
              className="mt-3 text-sm text-stone-600 outline-none dark:text-stone-400"
            >
              <p>
                Times are in {zoneName(zone)}
                {settings.timeZone === null && ", the time zone of this device"}.
              </p>
              {zone !== device && (
                <p className="mt-1">
                  This device is on {zoneName(device)}. Reminders keep to {placeTime(zone)} unless
                  you switch.
                </p>
              )}
              {storedZone !== null && (
                <p className="mt-1">
                  Until you save, your reminders stay on {zoneName(storedZone)}.
                </p>
              )}
              <div className="mt-2 flex flex-wrap gap-2 empty:hidden">
                {zone !== device && (
                  <button type="button" className={quietButton} onClick={() => chooseZone(device)}>
                    Switch to {placeTime(device)}
                  </button>
                )}
                {storedZone !== null && storedZone !== device && (
                  <button
                    type="button"
                    className={quietButton}
                    onClick={() => chooseZone(storedZone)}
                  >
                    Keep {placeTime(storedZone)}
                  </button>
                )}
              </div>
            </div>
          </section>

          <section>
            <h2 className="text-lg font-semibold">By email</h2>
            <p className="mt-1 text-sm text-stone-600 dark:text-stone-400">
              Reminder emails never contain anything you wrote.
            </p>
            {settings.email.stopped !== null && (
              <p role="note" className={`${notice} mt-3`}>
                {stoppedNotice(settings.email.stopped, email.address)}
              </p>
            )}
            <label className="mt-3 flex items-center gap-3 font-medium">
              <input
                type="checkbox"
                className={tickBox}
                checked={emailOn}
                disabled={sendTo === null && !emailOn}
                aria-describedby={email.state === "ready" ? undefined : whyNotId}
                onChange={(event) => {
                  setEmailWanted(event.target.checked);
                  // Agreeing belongs to one switching-on. Off and on again asks again.
                  setAgreed(false);
                  changed();
                }}
              />
              <span className="min-w-0 break-words">
                {email.address === null ? "Email me" : `Email me at ${email.address}`}
              </span>
            </label>
            {email.state !== "ready" && (
              <p id={whyNotId} className="mt-2 text-sm">
                {WHY_NO_EMAIL[email.state]}
              </p>
            )}
            {switchingOn && sendTo !== null && (
              <div className="mt-3 space-y-2 rounded-lg border border-stone-300 p-4 text-sm dark:border-stone-700">
                {emailAgreement(sendTo.address, sendTo.postalAddress).map((paragraph) => (
                  <p key={paragraph}>{paragraph}</p>
                ))}
                <label className="flex items-start gap-3 pt-1 font-medium">
                  <input
                    type="checkbox"
                    className={`${tickBox} mt-0.5`}
                    checked={agreed}
                    onChange={(event) => {
                      setAgreed(event.target.checked);
                      changed();
                    }}
                  />
                  <span>I agree to get these emails</span>
                </label>
              </div>
            )}
            {routeProblem === "email" && (
              <div className="mt-3">
                <SaveProblem error={save.error} />
              </div>
            )}
          </section>

          <TextMessages
            loaded={loaded}
            steps={phone}
            on={smsOn}
            switchingOn={smsSwitchingOn}
            agreed={smsAgreed}
            onSwitch={(on) => {
              setSmsWanted(on);
              // Agreeing belongs to one switching-on. Off and on again asks again.
              setSmsAgreedFor(null);
              changed();
            }}
            onAgree={(next) => {
              setSmsAgreedFor(next ? (textTo?.number ?? null) : null);
              changed();
            }}
            saveProblem={routeProblem === "sms" ? save.error : null}
          />
        </fieldset>

        {/* Said, not enforced: the times are worth saving before email is sorted out. */}
        {anyOn && !emailOn && !smsOn && (
          <p role="status" className={`${notice} mt-6`}>
            A reminder is switched on, but nothing will be sent until{" "}
            {canText ? "email or text messages are" : "email is"} switched on too.
          </p>
        )}
        {(emailOn || smsOn) && !anyOn && (
          <p role="status" className={`${notice} mt-6`}>
            {emailOn && smsOn
              ? "Email and text messages are"
              : emailOn
                ? "Email is"
                : "Text messages are"}{" "}
            switched on, but no reminder is, so nothing will be sent.
          </p>
        )}

        <div className="mt-6 flex flex-wrap items-center gap-3">
          {/* Not while a phone number step is on its way either: the two never cross. */}
          <button type="submit" className={mainButton} disabled={save.isPending || phone.pending}>
            {save.isPending ? "Saving…" : "Save"}
          </button>
          {saved && (
            <p role="status" className="text-sm">
              Saved.
            </p>
          )}
        </div>
        {refused !== null && (
          <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-400">
            {refused}
          </p>
        )}
        {wordingChanged !== null ? (
          <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-400">
            The wording for {wordingChanged === "email" ? "email" : "text message"} reminders has
            changed, so nothing was saved. Reload to read it.{" "}
            <button type="button" className="underline" onClick={() => window.location.reload()}>
              Reload
            </button>
          </p>
        ) : routeProblem !== null ? (
          // Said aloud where the reason is. This line is for someone looking at Save.
          // The one time the reason is not said aloud there, because the page itself
          // now shows it in its ordinary words, this line is the one said aloud.
          <p
            role={saidByThePage(save.error, sms) ? "alert" : undefined}
            className="mt-3 text-sm text-red-700 dark:text-red-400"
          >
            Nothing was saved. The reason is under "{ROUTE_HEADINGS[routeProblem]}", above.
          </p>
        ) : (
          save.isError && (
            <div className="mt-3">
              <SaveProblem error={save.error} />
            </div>
          )
        )}
        {/* Only once there is something to say: the page has other places where a
            problem is said aloud, and an empty one here would be found among them. */}
        {phone.support !== null && <Support text={phone.support} />}
      </form>
      {/* The forms the phone number steps belong to. Outside the form above, so that
        pressing Enter in the number or the code never saves the page. */}
      {phone.forms}
    </>
  );
}

/** One reminder: whether it is on, and its time. The time can be set while it is off. */
function ReminderRow(props: {
  kind: ReminderKind;
  value: ReminderTime;
  onChange: (next: ReminderTime) => void;
}) {
  const { value } = props;
  const timeId = useId();
  const label = REMINDER_LABELS[props.kind];
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-stone-200 p-4 dark:border-stone-800">
      <label className="flex items-center gap-3 font-medium">
        <input
          type="checkbox"
          className={tickBox}
          checked={value.on}
          onChange={(event) => props.onChange({ ...value, on: event.target.checked })}
        />
        {label}
      </label>
      <div>
        <label htmlFor={timeId} className="sr-only">
          {label} time
        </label>
        <input
          id={timeId}
          type="time"
          value={value.at}
          onChange={(event) => props.onChange({ ...value, at: event.target.value })}
          className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 dark:border-stone-700 dark:bg-stone-900"
        />
      </div>
    </div>
  );
}
