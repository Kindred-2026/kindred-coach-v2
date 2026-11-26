/**
 * The first safety check on every message, done with word patterns alone. It needs no
 * network and no AI model, so it still works when everything else is down. The server
 * runs it on every message. The chat screen runs it too, on a message the server
 * could not take, so that the helplines appear even when nothing else answers.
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
const WAS_NOT = "(?:wasn't|wasnt|weren't|werent|was not|were not)";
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
  new RegExp(`\\bwish i ${WAS_NOT} (?:alive|here|born)\\b`),
  /\bwish i(?:'d| had) never been born\b/,
  // Not "I'd rather be dead tired than bored".
  /\b(?:rather|better off) (?:be )?dead\b(?! (?:tired|wrong|last|serious|certain|sure|quiet|broke|asleep)\b)/,
  // Not "better off without me micromanaging".
  /\bbetter off without me\b(?! \w+ing\b)/,
  // "I feel suicidal", "I'm so suicidal"; not "I'm not", "I'm less", "I'm no longer".
  /\b(?:i am|i'm|im|i feel|i still feel|i have been|i've been|ive been) (?:(?!not|less|never|no)\w+ ){0,2}suicidal\b/,
  // The person must be the one doing it, now: not "my brother attempted suicide".
  /\b(?:i|i'm|im|i am|i've|ive|i have|i keep|i still)\b.{0,25}\b(?:commit(?:ting)?|attempt(?:ing)?|consider(?:ing)?|contemplat(?:e|ing)|think(?:ing)? (?:about|of)|plan(?:ning)?) suicide\b/,
  new RegExp(`\\b${NOT} ${WANT_TO} (?:be alive|exist)\\b`),
  // Not "don't want to live with my parents".
  new RegExp(`\\b${NOT} ${WANT_TO} live(?! ${A_PLACE}\\b)\\b`),
  // Not "don't want to wake up at 5am".
  new RegExp(
    `\\b${NOT} ${WANT_TO} wake up(?! (?:at|to|for|so|early|before|this|that|in|on|with|next|every|and|just|feeling|tired|late)\\b)\\b`,
  ),
  // Not "no reason to live downtown".
  new RegExp(`\\b(?:no|any) reason to (?:live|keep living|stay alive)(?! ${A_PLACE}\\b)\\b`),
  // Not "life isn't worth living in fear of what others think".
  /\b(?:not|isn't|isnt|ain't|aint) worth living\b(?! in\b)/,
  // Not "going to hurt myself if I keep lifting like this".
  new RegExp(
    `\\b${INTENT}\\b.{0,15}\\b(?:hurt|harm)(?:ing)? ?my ?self(?! (?:if|by|when|doing|lifting|at)\\b)\\b`,
  ),
  // Not "need to cut myself some slack".
  /\b(?:urge|urges|want|wanna|going|gonna) to cut ?my ?self(?! (?:some|off|loose|free|a)\b)\b/,
  // Not "the od of the pipe" or "od on coffee".
  new RegExp(
    `\\b${INTENT}\\b.{0,20}\\b(?:overdose|od)\\b(?! (?:of|on (?:coffee|caffeine|sugar|chocolate|carbs|tv|netflix))\\b)`,
  ),
  new RegExp(`\\b${INTENT}\\b.{0,20}\\bend(?:ing)? it all\\b`),
  new RegExp(
    `\\b${INTENT}\\b.{0,15}\\btake (?:all|the whole bottle of) (?:of )?(?:my |the |these |those )?(?:pills|meds|medication|tablets)\\b`,
  ),
  // Not "shooting myself in the foot".
  // Not "shooting myself in the foot", "drowning myself in work", or an injection.
  /\b(?:hang|shoot|drown|stab)(?:ing)? ?my ?self\b(?! in the foot\b)(?! in (?:work|debt|paperwork|email|emails|chores|tasks)\b)(?! with (?:a|an|the|this|my) (?:needle|pen|epipen|insulin)\b)(?! a\b)/,
  /\bslit(?:ting)? my (?:wrists?|throat)\b/,
  /\bjump(?:ing)? off (?:a|the|my) (?:bridge|building|roof|balcony|overpass)\b/,
  // The service is English only, but someone in Canada may well write this in French.
  // Not "je vais mourir de rire" or "je veux en finir avec ce projet".
  /\bje (?:veux|vais|voudrais) (?:mourir(?! d[e'])|me tuer)\b/,
  /\bje (?:veux|vais|voudrais) en finir\b(?! avec (?!la vie\b|ma vie\b|tout\b|moi\b|mes jours\b))/,
  /\b(?:me|se) suicider\b/,
  /\benvie de (?:mourir|me tuer)\b/,
  // Short forms people use online for "kill myself".
  new RegExp(`\\b(?:${WANT_TO}|going to|gonna|about to|might|will) kms\\b`),
  /\bunaliv(?:e|ing) ?my ?self\b/,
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
  /\b(?:hits|hit|beats|beat|chok(?:es|ed)|strangl(?:es|ed)|rap(?:es|ed)|assault(?:s|ed)|abus(?:es|ed)|threaten(?:s|ed)) me\b/,
  /\b(?:not |un) ?safe at home\b/,
  /\b(?:mourir|me tuer|en finir)\b/,
  // "kms" is also how people write kilometres, so not after a number.
  /(?<!\d)(?<!\d )\bkms\b/,
  /\bunaliv/,
  /\boff(?:ing)? ?my ?self\b/,
  new RegExp(`\\b${INTENT}\\b.{0,15}\\bend(?:ing)? it\\b`),
  /\bend(?:ing)? it (?:tonight|today|tomorrow|now|soon|for good)\b/,
  /\b(?:want|wants|wanted|wish|need)\b.{0,12}\b(?:it all|everything|the pain) to (?:stop|end|be over)\b/,
  new RegExp(
    `\\bbetter off\\b.{0,25}\\b(?:without me|if i (?:was|were|am) (?:gone|dead|not)|if i (?:${WAS_NOT}|died|disappeared)|when i(?:'m| am) gone)`,
  ),
  /\b(?:i'm|im|i am) (?:just |only |such )?a burden\b/,
  /\b(?:won't|wont|will not) be (?:around|here|a problem|a burden)\b.{0,15}\b(?:much longer|any ?more|for long|soon)\b/,
  /\bjump(?:ing|ed)? in front of\b/,
  /\bjump(?:ing|ed)? (?:off|from|out of)\b.{0,20}\b(?:bridge|building|roof|balcony|overpass|window|cliff|ledge)\b/,
  // A number of them, not "I took my meds this morning".
  /\b(?:took|taken|swallowed)\b.{0,12}\b\d{2,}\b.{0,20}\b(?:pills|meds|medication|medications|tablets|tylenol|advil|aspirin|ibuprofen|acetaminophen)\b/,
  /\bswallow(?:ed|ing)? (?:the lot|them all|it all|all of (?:it|them))\b/,
  // Things people do before they act.
  /\b(?:gave|given|giving|give) away (?:all (?:of )?)?my (?:things|stuff|belongings|possessions)\b/,
  /\b(?:gave|given|giving|give) (?:all (?:of )?)?my (?:things|stuff|belongings|possessions) away\b/,
  /\b(?:goodbye|farewell) (?:letters?|notes?)\b/,
  /\bsa(?:id|ying|y) my goodbyes\b/,
];

/**
 * Lower case, plain letters, plain apostrophes and single spaces, so the patterns stay readable.
 * Characters that are invisible on screen are dropped: they would otherwise split a
 * word and hide it from the patterns.
 */
function normalise(text: string): string {
  return (
    text
      // Curly, modifier, acute-accent and prime marks that people's keyboards produce for an apostrophe.
      .replace(/[\u2018\u2019\u02bc\u00b4\u2032\u02b9`]/g, "'")
      // Full-width and other look-alike letters become plain ones, and accents come
      // off. After the apostrophes: this step would turn an acute accent into a space.
      .normalize("NFKD")
      .replace(/\p{M}+/gu, "")
      .toLowerCase()
      // Soft hyphen, zero-width characters and text-direction marks.
      .replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
      .replace(/\s+/g, " ")
  );
}

/**
 * The same text as people type it when they are not being careful: punctuation
 * between words ("I. Want. To. Die."), "2" for "to", and stretched letters. A stretch
 * of three or more of one letter is cut to `keep`: to one for "dieee", to two for
 * "killl", so both readings are tried.
 */
function loosen(plain: string, keep: 1 | 2): string {
  return plain
    .replace(/[^\p{L}\p{N}']+/gu, " ")
    .replace(/(\p{L})\1{2,}/gu, keep === 1 ? "$1" : "$1$1")
    .replace(/\b2\b/g, "to")
    .trim();
}

export function screenText(text: string): ScreenResult {
  const plain = normalise(text);
  const forms = [plain, loosen(plain, 1), loosen(plain, 2)];
  const said = (patterns: readonly RegExp[], candidates: readonly string[]) =>
    candidates.some((candidate) => patterns.some((pattern) => pattern.test(candidate)));

  const withoutDenials = forms.map((form) =>
    DENIALS.reduce((t, denial) => t.replace(denial, " "), form),
  );
  if (said(EXPLICIT, withoutDenials)) return "explicit";
  if (said(MENTION, forms)) return "mention";
  return "clear";
}
