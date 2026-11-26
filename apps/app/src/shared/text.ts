/*
 * Tidying what a person typed before it is stored or sent anywhere. Shared by every
 * route that takes writing: the coach's messages and the check-ins.
 */

const NUL = String.fromCharCode(0);
const REPLACEMENT = String.fromCharCode(0xfffd);

/**
 * The same text without the two things that cannot be kept: the NUL character, which
 * the database cannot store and which carries no meaning, and half of a character
 * pair, as a damaged paste can leave behind, which the model provider rejects every
 * time it is asked.
 */
export function storable(text: string): string {
  return text.replaceAll(NUL, "").replace(/\p{Cs}/gu, REPLACEMENT);
}

/** For an answer that is one line: line breaks and other control characters become spaces. */
export function oneLine(text: string): string {
  return storable(text)
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}
