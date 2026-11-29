// A patron's first name: optional, short, letters only (any alphabet).

export const MAX_FIRST_NAME = 24;

export type NameResult = { ok: true; value: string } | { ok: false; error: string };

/** Trims and checks a first name. Empty is fine (it's optional). */
export function cleanFirstName(raw: unknown): NameResult {
  if (raw === undefined || raw === null) return { ok: true, value: "" };
  if (typeof raw !== "string") return { ok: false, error: "The name must be text." };
  const name = raw.normalize("NFC").replace(/\s+/g, " ").trim();
  if (!name) return { ok: true, value: "" };
  if ([...name].length > MAX_FIRST_NAME) return { ok: false, error: `A first name can be at most ${MAX_FIRST_NAME} letters.` };
  if (!/^[\p{L}\p{M}][\p{L}\p{M} .'’-]*$/u.test(name)) return { ok: false, error: "Use letters only for the name." };
  return { ok: true, value: name };
}

/** A member's PIN: 4 to 8 digits (the box's rule). */
export const MIN_PIN = 4;
export const MAX_PIN = 8;
export const isPin = (v: unknown): v is string => typeof v === "string" && /^\d{4,8}$/.test(v);
