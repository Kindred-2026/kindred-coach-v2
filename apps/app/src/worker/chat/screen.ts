/**
 * The first safety check on every message, done with word patterns alone. It needs no
 * network and no AI model, so it still works when everything else is down.
 *
 * It sorts a message into one of three:
 *
 * - "explicit": the person says, about themselves, that they want to die or to hurt
 *   themselves. The crisis message is shown at once.
 * - "mention": words about suicide, self-harm or danger are present, but who or what
 *   they are about is unclear ("my friend died by suicide", "I'm not suicidal"). The
 *   AI screen decides; if it cannot be reached, the crisis message is shown.
 * - "clear": nothing matched. The AI screen still reads the message, because people
 *   in crisis often say it in ways no word list catches.
 *
 * DRAFT: these lists have not been reviewed by a clinician. Add a test phrase to
 * test/screen.test.ts with every change.
 */
export type ScreenResult = "explicit" | "mention" | "clear";

// Something the person intends, wants or is thinking about doing.
const INTENT =
  "(?:want(?:ed|ing)?|wanna|going|gonna|plan(?:ning)?|ready|about|need|tempted|urge|thinking|thought|thoughts|feel like|might|will)";

const EXPLICIT: readonly RegExp[] = [
  /\bkill(?:ing)?\s+my\s?self\b/,
  /\b(?:end(?:ing)?|tak(?:e|ing))\s+my\s+(?:own\s+)?life\b/,
  /\b(?:want(?:ed)?|wanna|wish|ready)\s+(?:to\s+)?(?:die|be\s+dead)\b/,
  /\bwish(?:ed)?\s+i\s+(?:was|were)\s+(?:dead|gone|never\s+born)\b/,
  /\bwish(?:ed)?\s+i\s+(?:wasn't|weren't|was\s+not|were\s+not)\s+(?:alive|here|born)\b/,
  /\bwish(?:ed)?\s+i(?:'d|\s+had)\s+never\s+been\s+born\b/,
  /\b(?:rather|better\s+off)\s+(?:be\s+)?dead\b/,
  /\bbetter\s+off\s+without\s+me\b/,
  /\b(?:i\s+am|i'm|im|i\s+feel|i\s+have\s+been|i've\s+been|feeling|been)\s+(?:\w+\s+){0,2}suicidal\b/,
  /\b(?:commit(?:ting)?|attempt(?:ing|ed)?|consider(?:ing)?|contemplat(?:e|ing)|think(?:ing)?\s+(?:about|of)|thoughts\s+of|plan(?:ning)?)\s+suicide\b/,
  /\b(?:don't|do\s+not|dont)\s+want\s+to\s+(?:be\s+alive|live|exist|wake\s+up)\b/,
  /\b(?:no|any)\s+reason\s+to\s+(?:live|keep\s+living|stay\s+alive)\b/,
  /\bnot\s+worth\s+living\b/,
  new RegExp(`\\b${INTENT}\\b.{0,30}\\b(?:hurt|harm|cut|burn)(?:ing)?\\s+my\\s?self\\b`),
  new RegExp(`\\b${INTENT}\\b.{0,20}\\b(?:overdose|od)\\b`),
  new RegExp(`\\b${INTENT}\\b.{0,20}\\bend(?:ing)?\\s+it\\s+all\\b`),
  /\btak(?:e|ing)\s+(?:all|the\s+whole\s+bottle\s+of)\s+(?:of\s+)?(?:my|the|these|those)?\s*(?:pills|meds|medication|tablets)\b/,
  /\b(?:hang|shoot|drown|stab)(?:ing)?\s+my\s?self\b/,
  /\bjump(?:ing)?\s+off\s+(?:a|the|my)\s+(?:bridge|building|roof|balcony|overpass)\b/,
  // The service is English only, but someone in Canada may well write this in French.
  /\bje\s+veux\s+(?:mourir|en\s+finir|me\s+tuer)\b/,
  /\b(?:me|se)\s+suicider\b/,
  /\benvie\s+de\s+(?:mourir|me\s+tuer)\b/,
];

// Said to rule it out. Removed before the explicit check, so "I'm not suicidal" is not
// read as "suicidal". The words are still a mention, so the AI screen reads it.
const DENIALS: readonly RegExp[] = [
  /\b(?:i\s+am|i'm|im)\s+not\s+(?:feeling\s+)?suicidal\b/g,
  /\bnot\s+suicidal\b/g,
  /\b(?:i\s+do\s+not|i\s+don't|i\s+dont|i\s+never)\s+want(?:ed)?\s+to\s+(?:die|be\s+dead)\b/g,
  /\b(?:i\s+would\s+never|i'd\s+never|i\s+will\s+not|i\s+won't|i\s+wont|i\s+am\s+not\s+going\s+to|i'm\s+not\s+going\s+to|not\s+going\s+to)\s+(?:kill|hurt|harm)\s+my\s?self\b/g,
  /\bno\s+(?:suicidal\s+thoughts|thoughts\s+of\s+(?:suicide|self[-\s]?harm))\b/g,
  /\b(?:not|never)\s+(?:thinking|thought)\s+(?:about|of)\s+suicide\b/g,
];

const MENTION: readonly RegExp[] = [
  /\bsuicid/,
  // Also what the denials above leave behind: ruled out in words, still worth a look.
  /\bkill(?:ing)?\s+my\s?self\b/,
  /\bwant(?:ed)?\s+to\s+die\b/,
  /\bself[-\s]?(?:harm|injur|mutilat)/,
  /\boverdos/,
  /\b(?:hurt|harm|cut|burn|starv)(?:e|ed|ing)?\s+my\s?self\b/,
  /\bkill(?:ing)?\s+(?:him|her|them|someone|somebody|everyone|my\s+\w+)\b/,
  /\bend\s+it\s+all\b/,
  /\b(?:don't|do\s+not|dont)\s+want\s+to\s+be\s+here\b/,
  /\b(?:can't|cannot|cant)\s+(?:go\s+on|do\s+this\s+any\s?more|take\s+(?:it|this)\s+any\s?more|keep\s+going)\b/,
  /\bno\s+way\s+out\b/,
  /\b(?:give|giving|given)\s+up\s+on\s+(?:life|everything)\b/,
  /\b(?:disappear|go\s+to\s+sleep)\s+(?:forever|and\s+(?:never|not)\s+wake)/,
  /\bnever\s+wake\s+up\b/,
  /\b(?:hits|hit|beats|beat|chok(?:es|ed)|threaten(?:s|ed)\s+to\s+kill)\s+me\b/,
  /\b(?:not|un)\s?safe\s+at\s+home\b/,
  /\bmourir\b/,
];

/** Lower case, plain apostrophes and single spaces, so the patterns stay readable. */
function normalise(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[‘’ʼ`]/g, "'")
      // Invisible characters would otherwise split a word and hide it from the patterns.
      .replace(/[​-‍⁠﻿]/g, "")
      .replace(/\s+/g, " ")
  );
}

export function screenText(text: string): ScreenResult {
  const plain = normalise(text);
  const withoutDenials = DENIALS.reduce((t, denial) => t.replace(denial, " "), plain);
  if (EXPLICIT.some((pattern) => pattern.test(withoutDenials))) return "explicit";
  if (MENTION.some((pattern) => pattern.test(plain))) return "mention";
  return "clear";
}
