/**
 * Phone numbers for text-message reminders. Only Canadian and US mobile numbers are
 * taken, and they are kept in one form: "+1" and ten digits, such as +17805550123.
 */

/** The form every stored number has. The database checks the same shape. */
export const E164_NORTH_AMERICA = /^\+1[2-9][0-9]{9}$/;

/**
 * Area codes that begin "+1" like Canadian and US ones but belong to other countries
 * (the Caribbean and Bermuda). A text to one of them is an international text.
 */
const OTHER_COUNTRIES = new Set([
  "242", // Bahamas
  "246", // Barbados
  "264", // Anguilla
  "268", // Antigua and Barbuda
  "284", // British Virgin Islands
  "345", // Cayman Islands
  "441", // Bermuda
  "473", // Grenada
  "649", // Turks and Caicos
  "658", // Jamaica
  "664", // Montserrat
  "721", // Sint Maarten
  "758", // Saint Lucia
  "767", // Dominica
  "784", // Saint Vincent and the Grenadines
  "809", // Dominican Republic
  "829", // Dominican Republic
  "849", // Dominican Republic
  "868", // Trinidad and Tobago
  "869", // Saint Kitts and Nevis
  "876", // Jamaica
]);

/**
 * Turns a number as people type it ("780-555-0123", "(780) 555 0123",
 * "+1 780 555 0123", "1 780 555 0123") into "+17805550123". Null for anything that
 * is not a Canadian or US number.
 */
export function toE164(typed: string): string | null {
  const text = typed.trim();
  // Digits with the usual spacing and punctuation, and nothing else.
  if (!/^\+?[0-9 ().-]{10,24}$/.test(text)) return null;
  const digits = text.replace(/[^0-9]/g, "");
  const national =
    digits.length === 11 && digits.startsWith("1")
      ? digits.slice(1)
      : digits.length === 10 && !text.startsWith("+")
        ? digits
        : null;
  // The area code and the three digits after it never begin with 0 or 1.
  if (national === null || !/^[2-9][0-9]{2}[2-9][0-9]{6}$/.test(national)) return null;
  if (OTHER_COUNTRIES.has(national.slice(0, 3))) return null;
  return `+1${national}`;
}
