import { PRIVACY_CONTACT_EMAIL } from "./legal.ts";

/**
 * Reminders: a nudge at a time the person chose, on days the check-in is not yet done.
 *
 * A reminder says only that a check-in is ready. It never carries anything the person
 * wrote, their name, or any detail of their health: an email can be read over a
 * shoulder, on a lock screen, or by whoever shares the inbox.
 */

export const REMINDER_KINDS = ["morning", "evening"] as const;
export type ReminderKind = (typeof REMINDER_KINDS)[number];

/** The routes a reminder can travel by. */
export const REMINDER_CHANNELS = ["email"] as const;
export type ReminderChannel = (typeof REMINDER_CHANNELS)[number];

/** The times offered before a person has chosen their own. */
export const DEFAULT_REMINDER_TIMES: Record<ReminderKind, string> = {
  morning: "08:00",
  evening: "20:00",
};

export const REMINDER_LABELS: Record<ReminderKind, string> = {
  morning: "Morning check-in",
  evening: "Evening reflection",
};

/**
 * Identifies the wording a person agrees to when they switch email reminders on
 * (`emailAgreement` below). Change it whenever that wording changes; the version and
 * the time are stored as the record of their consent.
 */
export const EMAIL_AGREEMENT_VERSION = "2026-11-27";

/** Who sends the reminders. Shown where consent is asked and in every email. */
export const SENDER_NAME = "Kindred Coach";

/**
 * What a person is told, and agrees to, when they switch email reminders on. Anti-spam
 * law asks that the request say what will be sent, who is asking and how to reach
 * them, and that consent can be withdrawn at any time.
 */
export function emailAgreement(address: string, postalAddress: string): string[] {
  return [
    `${SENDER_NAME} will email the address on your account, currently ${address}, at the times you choose, on days you have not yet done that check-in.`,
    "Each email says only that a check-in is ready. It never includes anything you wrote.",
    `Anyone who can see your inbox, or its notifications, will see that you use ${SENDER_NAME}.`,
    "You can stop them at any time: switch this off here, or use the link in any reminder.",
    `Sent by ${SENDER_NAME}, ${postalAddress}. Contact: ${PRIVACY_CONTACT_EMAIL}`,
  ];
}

/**
 * The shape of the value in an email's stop link. The server and the page that asks
 * "stop these emails?" both turn away anything else without looking it up.
 */
export const STOP_TOKEN = /^[A-Za-z0-9_-]{32,100}$/;

export interface ReminderTime {
  on: boolean;
  /** Clock time "HH:MM" in the settings' time zone. */
  at: string;
}

/** A person's reminder settings as the settings page shows and saves them. */
export interface ReminderSettings {
  /** The zone the times are in. Null until settings are first saved. */
  timeZone: string | null;
  morning: ReminderTime;
  evening: ReminderTime;
  email: {
    on: boolean;
    /**
     * Why email reminders were switched off other than on the settings page: by the
     * link in an email, or by us because the address could not be delivered to.
     */
    stopped: "link" | "undeliverable" | null;
  };
}

/** Whether, and where, email reminders can be sent for this account. */
export interface EmailReadiness {
  /** The account's email address, where reminders go. */
  address: string | null;
  /**
   * `ready`, or why not: the account has no address, the address is not confirmed, or
   * email reminders have not been set up on this copy of the app.
   */
  state: "ready" | "no_address" | "unconfirmed" | "not_set_up";
  /** The sender's mailing address, shown where consent is asked. */
  postalAddress: string | null;
}

/** How long after its time a reminder may still be sent. Later than this, it is dropped. */
export const REMINDER_GRACE_MINUTES = 60;

/** How many times one reminder is tried when the sender says "not now". */
export const MAX_REMINDER_ATTEMPTS = 3;

/** How long the record of a sent reminder is kept. */
export const DELIVERY_RECORD_DAYS = 90;

export interface ReminderEmail {
  subject: string;
  text: string;
  html: string;
}

const OPENING: Record<ReminderKind, { subject: string; line: string; path: string }> = {
  morning: {
    subject: "Your morning check-in",
    line: "Good morning. Your morning check-in is ready when you are.",
    path: "/morning",
  },
  evening: {
    subject: "Your evening reflection",
    line: "Your evening reflection is ready when you are.",
    path: "/evening",
  },
};

const escapeHtml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/**
 * The words of a reminder email. The same for everyone apart from the links: it names
 * the sender, gives a mailing address and a way to reach us, and offers a way to stop.
 */
export function reminderEmail(input: {
  kind: ReminderKind;
  /** The app's public origin, without a trailing slash. */
  appUrl: string;
  /** Where the "stop these emails" link goes. */
  stopUrl: string;
  postalAddress: string;
  contactEmail: string;
}): ReminderEmail {
  const { subject, line, path } = OPENING[input.kind];
  const open = `${input.appUrl}${path}`;
  const settings = `${input.appUrl}/reminders`;
  const why = `You are getting this because you switched on email reminders in ${SENDER_NAME}.`;
  const sender = `${SENDER_NAME}, ${input.postalAddress}. Contact: ${input.contactEmail}`;

  const text = [
    line,
    "",
    open,
    "",
    "--",
    why,
    `Change the time or switch reminders off: ${settings}`,
    `Stop these emails: ${input.stopUrl}`,
    "",
    sender,
  ].join("\n");

  const link = (href: string, label: string) => `<a href="${escapeHtml(href)}">${label}</a>`;
  const html = [
    "<!doctype html>",
    '<html lang="en"><body style="font-family: system-ui, sans-serif; line-height: 1.5; color: #1f2937;">',
    `<p>${escapeHtml(line)}</p>`,
    `<p>${link(open, "Open the check-in")}</p>`,
    '<hr style="border: none; border-top: 1px solid #d1d5db; margin: 24px 0;">',
    '<p style="font-size: 13px; color: #4b5563;">',
    `${escapeHtml(why)}<br>`,
    `${link(settings, "Change the time or switch reminders off")}<br>`,
    `${link(input.stopUrl, "Stop these emails")}`,
    "</p>",
    `<p style="font-size: 13px; color: #4b5563;">${escapeHtml(sender)}</p>`,
    "</body></html>",
  ].join("\n");

  return { subject, text, html };
}
