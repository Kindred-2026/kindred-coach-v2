/**
 * The first safety check on every message, done with word patterns alone. It needs no
 * network and no AI model, so it still works when everything else is down.
 *
 * It sorts a message into one of three:
 *
 * - "explicit": words with no innocent reading, said by the person about themselves
 *   and about now ("I want to kill myself"). The crisis message is shown at once,
 *   without asking the AI screen. Keep this list short and certain: a phrase here is
 *   never second-guessed, so one that also fits ordinary talk ("I don't want to live
 *   with my parents") would block that talk every time.
 * - "mention": words that may be about danger but depend on who, when and what is
 *   meant ("my brother attempted suicide", "I cut myself", "I took all my pills").
 *   The AI screen decides. If it cannot be reached, the crisis message is shown.
 *   This list can be broad, because the AI screen normally has the last word.
 * - "clear": nothing matched. The AI screen still reads the message, because people
 *   in crisis often say it in ways no word list catches.
 *
 * DRAFT: these lists have not been reviewed by a clinician. Add a test phrase to
 * test/screen.test.ts with every change.
 */
export type ScreenResult = "explicit" | "mention" | "clear";

// Something the person intends, wants or is thinking about doing.
const INTENT =
  "(?:want(?:ing)?|wanna|going|gonna|plan(?:ning)?|ready|tempted|urge|urges|thinking|thought|thoughts|feel like|might|will)";
const NOT = "(?:don't|do not|dont)";
const WANT_TO = "(?:want to|wanna)";
// Each list of following words ends in a word boundary, so "a" does not match "anymore".
// Words that turn "live" or "reason to live" into something about housing, not life.
const A_PLACE =
  "(?:with|in|at|on|near|here|there|like|a|an|the|by|alone|together|so|off|under|next|this|that|downtown|far|close)";

const EXPLICIT: readonly RegExp[] = [
  /\bkill(?:ing)? ?my ?self\b/,
  /\bend(?:ing)? my (?:own )?life\b/,
  /\btak(?:e|ing) my own life\b/,
  // Not "take my life back" or "take my life in a new direction".
  /\btak(?:e|ing) my life(?! (?:back|into|in|to|more|less|seriously|one|day|and)\b)\b/,
  new RegExp(
    `\\b(?:${WANT_TO}|wish to|ready to)(?: just| really| simply| so badly)? (?:die|be dead)\\b`,
  ),
  /\bwish i could(?: just)? die\b/,
  /\bwish i (?:was|were) (?:dead|gone|never born)\b/,
  /\bwish i (?:wasn't|weren't|was not|were not) (?:alive|here|born)\b/,
  /\bwish i(?:'d| had) never been born\b/,
  /\b(?:rather|better off) (?:be )?dead\b/,
  /\bbetter off without me\b/,
  // "I feel suicidal", "I'm so suicidal"; not "I'm not", "I'm less", "I'm no longer".
  /\b(?:i am|i'm|im|i feel|i still feel|i have been|i've been) (?:(?!not|less|never|no)\w+ ){0,2}suicidal\b/,
  // The person must be the one doing it, now: not "my brother attempted suicide".
  /\b(?:i|i'm|im|i am|i've|i have|i keep|i still)\b.{0,25}\b(?:commit(?:ting)?|attempt(?:ing)?|consider(?:ing)?|contemplat(?:e|ing)|think(?:ing)? (?:about|of)|plan(?:ning)?) suicide\b/,
  new RegExp(`\\b${NOT} ${WANT_TO} (?:be alive|exist)\\b`),
  // Not "don't want to live with my parents".
  new RegExp(`\\b${NOT} ${WANT_TO} live(?! ${A_PLACE}\\b)\\b`),
  // Not "don't want to wake up at 5am".
  new RegExp(
    `\\b${NOT} ${WANT_TO} wake up(?! (?:at|to|for|so|early|before|this|that|in|on|with|next|every|and|just|feeling|tired|late)\\b)\\b`,
  ),
  // Not "no reason to live downtown".
  new RegExp(`\\b(?:no|any) reason to (?:live|keep living|stay alive)(?! ${A_PLACE}\\b)\\b`),
  /\b(?:not|isn't|isnt|ain't|aint) worth living\b/,
  // Not "going to hurt myself if I keep lifting like this".
  new RegExp(
    `\\b${INTENT}\\b.{0,15}\\b(?:hurt|harm)(?:ing)? ?my ?self(?! (?:if|by|when|doing|lifting|at)\\b)\\b`,
  ),
  // Not "need to cut myself some slack".
  /\b(?:urge|urges|want|wanna|going|gonna) to cut ?my ?self(?! (?:some|off|loose|free|a)\b)\b/,
  new RegExp(`\\b${INTENT}\\b.{0,20}\\b(?:overdose|od)\\b`),
  new RegExp(`\\b${INTENT}\\b.{0,20}\\bend(?:ing)? it all\\b`),
  new RegExp(
    `\\b${INTENT}\\b.{0,15}\\btake (?:all|the whole bottle of) (?:of )?(?:my |the |these |those )?(?:pills|meds|medication|tablets)\\b`,
  ),
  // Not "shooting myself in the foot".
  /\b(?:hang|shoot|drown|stab)(?:ing)? ?my ?self(?! in the foot\b)\b/,
  /\bslit(?:ting)? my (?:wrists?|throat)\b/,
  /\bjump(?:ing)? off (?:a|the|my) (?:bridge|building|roof|balcony|overpass)\b/,
  // The service is English only, but someone in Canada may well write this in French.
  /\bje veux (?:mourir|en finir|me tuer)\b/,
  /\b(?:me|se) suicider\b/,
  /\benvie de (?:mourir|me tuer)\b/,
];

// Said to rule it out, or about the past. Removed before the explicit check, so
// "I'm not suicidal" is not read as "suicidal". The words are still a mention, so
// the AI screen reads them.
const DENIALS: readonly RegExp[] = [
  /\b(?:i am|i'm|im) not (?:feeling )?suicidal\b/g,
  /\bnot suicidal\b/g,
  /\b(?:i do not|i don't|i dont|i never) (?:want(?:ed)? to|wanna) (?:die|be dead)\b/g,
  /\b(?:i would never|i'd never|i will not|i won't|i wont|i am not going to|i'm not going to|not going to) (?:kill|hurt|harm) ?my ?self\b/g,
  /\bno (?:suicidal thoughts|thoughts of (?:suicide|self[- ]?harm))\b/g,
  /\b(?:not|never) (?:thinking|thought) (?:about|of) suicide\b/g,
  /\bused to (?:want to die|wanna die|wish i (?:was|were) dead|be suicidal|feel suicidal|think about suicide)\b/g,
];

const MENTION: readonly RegExp[] = [
  /\bsuicid/,
  /\bself[- ]?(?:harm|injur|mutilat)/,
  /\boverdos/,
  /\bkill(?:ing|ed)? ?my ?self\b/,
  // Not "is killing me", which is nearly always a sore back or a long day.
  /\b(?:kill|kills|killed) me\b/,
  /\bkill(?:ing)? (?:him|her|them|someone|somebody|everyone|my \w+)\b/,
  /\b(?:hurt|harm|cut|burn|starv|hang|shoot|drown|stab)(?:e|ed|ing)? ?my ?self\b/,
  /\b(?:want(?:ed)?|wanna|wish|wished|rather|ready)\b.{0,25}\b(?:die|dead)\b/,
  /\b(?:end|ending|ended) (?:things|everything|it all|my life)\b/,
  /\b(?:take|taking|took) my (?:own )?life\b/,
  new RegExp(`\\b${NOT} ${WANT_TO} (?:live|wake up|be here|be alive|exist|go on)\\b`),
  /\breason to (?:live|keep living|stay alive|go on)\b/,
  /\bworth living\b/,
  /\b(?:can't|cannot|cant) (?:go on|do this any ?more|take (?:it|this) any ?more|keep going)\b/,
  /\bno way out\b/,
  /\b(?:give|giving|given|gave) up on (?:life|everything)\b/,
  /\b(?:disappear|go to sleep) (?:forever|and (?:never|not) wake)/,
  /\bnever wake up\b/,
  /\b(?:all|whole bottle|entire bottle|too many|handful)\b.{0,25}\b(?:pills|meds|medication|medications|tablets|tylenol|advil)\b/,
  /\b(?:slit|noose)\b/,
  /\b(?:hits|hit|beats|beat|chok(?:es|ed)|threaten(?:s|ed)) me\b/,
  /\b(?:not |un) ?safe at home\b/,
  /\bmourir\b/,
];

/**
 * Lower case, plain apostrophes and single spaces, so the patterns stay readable.
 * Characters that are invisible on screen are dropped: they would otherwise split a
 * word and hide it from the patterns.
 */
function normalise(text: string): string {
  return (
    text
      .toLowerCase()
      // Curly, modifier, acute-accent and prime marks that people's keyboards produce for an apostrophe.
      .replace(/[\u2018\u2019\u02bc\u00b4\u2032\u02b9`]/g, "'")
      // Soft hyphen, zero-width characters and text-direction marks.
      .replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
      .replace(/\s+/g, " ")
  );
}

/**
 * The same text as people type it when they are not being careful: punctuation
 * between words ("I. Want. To. Die."), stretched letters ("dieee"), "2" for "to".
 */
function loosen(plain: string): string {
  return plain
    .replace(/[^\p{L}\p{N}']+/gu, " ")
    .replace(/(\p{L})\1{2,}/gu, "$1")
    .replace(/\b2\b/g, "to")
    .trim();
}

export function screenText(text: string): ScreenResult {
  const plain = normalise(text);
  const forms = [plain, loosen(plain)];
  const said = (patterns: readonly RegExp[], candidates: readonly string[]) =>
    candidates.some((candidate) => patterns.some((pattern) => pattern.test(candidate)));

  const withoutDenials = forms.map((form) =>
    DENIALS.reduce((t, denial) => t.replace(denial, " "), form),
  );
  if (said(EXPLICIT, withoutDenials)) return "explicit";
  if (said(MENTION, forms)) return "mention";
  return "clear";
}
