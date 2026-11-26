/**
 * The one place crisis wording and helplines live. The chat screen, the stored crisis
 * message and the instructions given to the AI model all read from here, so they
 * cannot drift apart.
 *
 * DRAFT: this wording has not been reviewed by a clinician. It must be before the
 * coach is opened to the public. Whoever reviews it should update `CRISIS_REVIEW`.
 *
 * The helplines are Canadian because the service is offered only in Canada
 * (see regions.ts). Each was checked against its own website on the date below.
 */
export const CRISIS_REVIEW = {
  clinicalReview: "none yet",
  helplinesChecked: "2026-11-24",
} as const;

export interface CrisisResource {
  id: string;
  name: string;
  description: string;
  contacts: readonly { label: string; href: string }[];
}

export const CRISIS_RESOURCES: readonly CrisisResource[] = [
  {
    id: "emergency",
    name: "Emergency services",
    description: "If you or someone else is in immediate danger.",
    contacts: [{ label: "Call 911", href: "tel:911" }],
  },
  {
    id: "988",
    name: "9-8-8 Suicide Crisis Helpline",
    description: "Call or text, 24 hours a day, every day, anywhere in Canada.",
    contacts: [
      { label: "Call 9-8-8", href: "tel:988" },
      { label: "Text 9-8-8", href: "sms:988" },
    ],
  },
  {
    id: "hope-for-wellness",
    name: "Hope for Wellness Helpline",
    description: "For Indigenous people across Canada, 24 hours a day, every day.",
    contacts: [
      { label: "Call 1-855-242-3310", href: "tel:+18552423310" },
      { label: "Chat online", href: "https://www.hopeforwellness.ca/" },
    ],
  },
];

/**
 * What the app says, word for word, when a message suggests someone may be in danger.
 * It is stored as the reply, so it must make sense as plain text on its own: in the
 * data export, and to the AI model when it reads the conversation back.
 */
const HELPLINES_IN_FULL = [
  "If you or someone else is in immediate danger, call 911.",
  "To talk with someone now, call or text 9-8-8, the Suicide Crisis Helpline. It is open 24 hours a day, every day, anywhere in Canada.",
  "The Hope for Wellness Helpline is there for Indigenous people at 1-855-242-3310, also 24 hours a day.",
];

export const CRISIS_MESSAGE = [
  "I'm glad you told me. I'm an AI, not a crisis service, and what you've written deserves a real person right now.",
  "",
  ...HELPLINES_IN_FULL,
  "",
  "If I've misread what you wrote, I'm sorry. Tell me more and we'll carry on.",
].join("\n");

/**
 * What a check-in screen says when something written there has worrying words in it.
 * A check-in is not a conversation: nobody answers it, so the message must not sound
 * as though someone has read it, and must not promise that it was saved.
 *
 * DRAFT, like the rest of this file.
 */
export const CHECK_IN_SUPPORT_MESSAGE = [
  "Some of what you wrote sounds heavy. Nobody reads your check-ins as you write them, so if you may be in danger, please reach a real person now.",
  "",
  ...HELPLINES_IN_FULL,
  "",
  "If this doesn't apply to you, these numbers are here whenever you need them.",
].join("\n");

/**
 * The two numbers anyone can use, in one line. It goes with every message that says
 * no reply is coming, whatever the reason: the person may have been waiting on one.
 */
export const HELPLINES_IN_BRIEF =
  "If you are in immediate danger, call 911. To talk with someone now, call or text 9-8-8.";

/**
 * Shown when a message could not be checked for signs of danger, so the coach was not
 * asked to answer it.
 */
export const CANNOT_REPLY_MESSAGE = `Kindred can't reply right now. Your message is saved, and you can ask for a reply in a little while. ${HELPLINES_IN_BRIEF}`;

/** The same helplines as sentences, for the instructions given to the AI model. */
export const CRISIS_LINES_FOR_MODEL = [
  "In immediate danger: call 911.",
  "To talk with someone now: call or text 9-8-8, the Suicide Crisis Helpline, open 24 hours a day, every day, anywhere in Canada. It also takes calls from people worried about someone else.",
  "For Indigenous people: the Hope for Wellness Helpline, 1-855-242-3310, 24 hours a day.",
].join("\n");
