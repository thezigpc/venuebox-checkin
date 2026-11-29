// The venue's settings, with their limits. Everything stored goes through here, so a
// hand-edited or old settings.json can't put a nonsense value into effect.

import { DEFAULT_COUNTRY, isCountry } from "./phone.js";

export interface Settings {
  /** Standalone name (on a box the venue's name for the app wins). */
  name: string;
  /** The same number again within this many hours is the same visit. */
  repeatWindowHours: number;
  /** ISO country code: how typed numbers are read and shown. */
  country: string;
  /** Visits are deleted this many days after they happened. */
  retentionDays: number;
  /** A phone at the venue (on its internet) may check in from the app's own page: no kiosk needed. Box only. */
  phoneCheckIn: boolean;
  /** Phones may check in only while the venue is open (its hours are the box's, under Venue). */
  hoursOnly: boolean;
  /** With hoursOnly: phones may start this many minutes before opening… */
  hoursEarlyMin: number;
  /** …and keep going this many minutes after closing. */
  hoursLateMin: number;
}

export const DEFAULT_NAME = "Check-in";

export const DEFAULT_SETTINGS: Settings = {
  name: "",
  repeatWindowHours: 4,
  country: DEFAULT_COUNTRY,
  retentionDays: 365,
  phoneCheckIn: false,
  hoursOnly: false,
  hoursEarlyMin: 0,
  hoursLateMin: 0,
};

const SWITCHES = ["phoneCheckIn", "hoursOnly"] as const satisfies readonly (keyof Settings)[];

export const LIMITS = {
  repeatWindowHours: [1, 24],
  retentionDays: [30, 1825],
  hoursEarlyMin: [0, 240],
  hoursLateMin: [0, 240],
} as const satisfies Partial<Record<keyof Settings, readonly [number, number]>>;

export const MAX_NAME_SETTING = 60;

export type SettingsResult = { ok: true; value: Settings } | { ok: false; error: string };

const LABELS: Record<keyof typeof LIMITS, string> = {
  repeatWindowHours: "Hours before the same number counts as a new visit",
  retentionDays: "Days to keep visits",
  hoursEarlyMin: "Minutes before opening",
  hoursLateMin: "Minutes after closing",
};

/** Applies a patch from the staff page; refuses out-of-range values with a message. */
export function mergeSettings(current: Settings, patch: unknown): SettingsResult {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return { ok: false, error: "Nothing to save." };
  const p = patch as Record<string, unknown>;
  const next: Settings = { ...current };
  for (const key of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
    if (p[key] === undefined) continue;
    const v = Number(p[key]);
    const [min, max] = LIMITS[key];
    if (!Number.isInteger(v) || v < min || v > max) return { ok: false, error: `${LABELS[key]}: a whole number from ${min} to ${max}.` };
    next[key] = v;
  }
  for (const key of SWITCHES) {
    if (p[key] === undefined) continue;
    if (typeof p[key] !== "boolean") return { ok: false, error: "That switch is on or off." };
    next[key] = p[key];
  }
  if (p.country !== undefined) {
    if (!isCountry(p.country)) return { ok: false, error: "Choose a country from the list." };
    next.country = p.country;
  }
  if (p.name !== undefined) {
    if (typeof p.name !== "string") return { ok: false, error: "The name must be text." };
    const name = p.name.replace(/\s+/g, " ").trim();
    if (name.length > MAX_NAME_SETTING) return { ok: false, error: `The name can be at most ${MAX_NAME_SETTING} characters.` };
    next.name = name;
  }
  return { ok: true, value: next };
}

/** Settings from disk: anything missing or invalid falls back to the default, field by field. */
export function settingsFromStored(raw: unknown): Settings {
  let s: Settings = { ...DEFAULT_SETTINGS };
  if (!raw || typeof raw !== "object") return s;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!(k in DEFAULT_SETTINGS)) continue;
    const r = mergeSettings(s, { [k]: v });
    if (r.ok) s = r.value;
  }
  return s;
}
