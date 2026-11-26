// Phone numbers: parsed with the venue's country, stored as E.164 ("+18285550142"), and shown
// masked ("(•••) •••-0142") everywhere except where staff reveal one on purpose.
//
// The kiosk keypad only has digits, so patrons type a national number; an international one
// can be typed with its country code where the country's own rules allow it (1… in the US).

import { AsYouType, getCountries, parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/min";

export const DEFAULT_COUNTRY = "US";

/** The countries the staff page offers (any country libphonenumber knows is accepted). */
export const COUNTRIES: { code: string; name: string }[] = [
  { code: "US", name: "United States" },
  { code: "CA", name: "Canada" },
  { code: "MX", name: "Mexico" },
  { code: "GB", name: "United Kingdom" },
  { code: "IE", name: "Ireland" },
  { code: "AU", name: "Australia" },
  { code: "NZ", name: "New Zealand" },
  { code: "DE", name: "Germany" },
  { code: "FR", name: "France" },
  { code: "ES", name: "Spain" },
  { code: "IT", name: "Italy" },
  { code: "NL", name: "Netherlands" },
  { code: "PT", name: "Portugal" },
  { code: "SE", name: "Sweden" },
  { code: "NO", name: "Norway" },
  { code: "DK", name: "Denmark" },
  { code: "FJ", name: "Fiji" },
  { code: "VU", name: "Vanuatu" },
  { code: "ZA", name: "South Africa" },
  { code: "BR", name: "Brazil" },
  { code: "JP", name: "Japan" },
];

const KNOWN = new Set<string>(getCountries());

export function isCountry(code: unknown): code is string {
  return typeof code === "string" && KNOWN.has(code);
}

/** E.164 allows 15 digits; a national number with a trunk prefix can be one or two longer. */
export const MAX_TYPED_DIGITS = 17;
const E164 = /^\+[1-9]\d{6,14}$/;

export const digitsOnly = (s: string): string => s.replace(/\D/g, "");

export function isE164(s: unknown): s is string {
  return typeof s === "string" && E164.test(s);
}

/** What the patron typed, as E.164, or null when it isn't a valid number for the country. */
export function parsePhone(typed: string, country: string = DEFAULT_COUNTRY): string | null {
  const digits = digitsOnly(String(typed ?? ""));
  if (digits.length < 5 || digits.length > MAX_TYPED_DIGITS || !isCountry(country)) return null;
  const n = parsePhoneNumberFromString(digits, country as CountryCode);
  if (!n || !n.isValid() || !isE164(n.number)) return null;
  return n.number;
}

/** The digits typed so far, formatted as the country writes numbers: "828555" → "(828) 555". */
export function formatTyping(digits: string, country: string = DEFAULT_COUNTRY): string {
  const d = digitsOnly(digits);
  if (!d) return "";
  if (!isCountry(country)) return d;
  const out = new AsYouType(country as CountryCode).input(d);
  // Never show fewer digits than were typed (the formatter drops what it can't place).
  return digitsOnly(out).length === d.length ? out : d;
}

/** A stored number the way its own country writes it: "(828) 555-0142". */
export function formatNational(e164: string): string {
  const n = parsePhoneNumberFromString(e164);
  return n ? n.formatNational() : e164;
}

export function last4(e164: string): string {
  return digitsOnly(e164).slice(-4);
}

/** Every digit but the last four hidden: "(•••) •••-0142". Safe to show and to log. */
export function maskPhone(e164: string): string {
  const shown = formatNational(e164);
  let keep = 4;
  let out = "";
  for (let i = shown.length - 1; i >= 0; i--) {
    const c = shown[i];
    if (c >= "0" && c <= "9") out = (keep-- > 0 ? c : "•") + out;
    else out = c + out;
  }
  return out;
}
