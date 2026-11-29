// What staff may change about a member from the counter screen, with its limits. The server
// checks every edit with this; the page uses the same limits for its fields.

import { cleanFirstName } from "./names.js";

export const MAX_NICKNAME = 24;
export const MAX_NOTE = 500;
export const MAX_TAGS = 12;
export const MAX_TAG = 20;
export const MAX_BLOCK_REASON = 100;
export const MAX_POINTS_STEP = 10_000;
export const MAX_POINTS_NOTE = 80;

/** undefined: leave it as it is. */
export interface MemberEdit {
  firstName?: string;
  /** "" clears it. */
  nickname?: string;
  /** For staff only ("Tips well"). "" clears it. */
  note?: string;
  /** Lower case: "regular", "vip". */
  tags?: string[];
  /** Month and day only. null clears it. */
  birthday?: { month: number; day: number } | null;
  /** Staff saw ID (when, never what it said). */
  ageChecked?: boolean;
  /** Blocked members can't check in. The reason is for staff. */
  blocked?: boolean;
  blockedReason?: string;
}

export type EditResult<T> = { ok: true; value: T } | { ok: false; error: string };

const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const oneLine = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim();

/** A tag as kept: lower case, letters, digits, spaces, - and _. "" when it isn't one. */
export function cleanTag(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const t = oneLine(raw).toLowerCase();
  return t.length <= MAX_TAG && /^[\p{L}\p{N}][\p{L}\p{N} _-]*$/u.test(t) ? t : "";
}

export function cleanMemberEdit(raw: unknown): EditResult<MemberEdit> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "Nothing to save." };
  const p = raw as Record<string, unknown>;
  const out: MemberEdit = {};
  if (p.firstName !== undefined) {
    const n = cleanFirstName(p.firstName);
    if (!n.ok) return n;
    out.firstName = n.value;
  }
  if (p.nickname !== undefined) {
    if (typeof p.nickname !== "string") return { ok: false, error: "The nickname must be text." };
    const n = oneLine(p.nickname);
    if ([...n].length > MAX_NICKNAME) return { ok: false, error: `A nickname can be at most ${MAX_NICKNAME} characters.` };
    out.nickname = n;
  }
  if (p.note !== undefined) {
    if (typeof p.note !== "string") return { ok: false, error: "The note must be text." };
    // One line, as the box keeps it.
    const n = oneLine(p.note);
    if ([...n].length > MAX_NOTE) return { ok: false, error: `A note can be at most ${MAX_NOTE} characters.` };
    out.note = n;
  }
  if (p.tags !== undefined) {
    if (!Array.isArray(p.tags)) return { ok: false, error: "Tags must be a list." };
    const tags = [...new Set(p.tags.map(cleanTag))];
    if (tags.includes("")) return { ok: false, error: `A tag is a word or two: letters and digits, at most ${MAX_TAG} characters.` };
    if (tags.length > MAX_TAGS) return { ok: false, error: `A member can have at most ${MAX_TAGS} tags.` };
    out.tags = tags;
  }
  if (p.birthday !== undefined) {
    if (p.birthday === null) out.birthday = null;
    else {
      const b = p.birthday as { month?: unknown; day?: unknown };
      const month = Number(b?.month);
      const day = Number(b?.day);
      if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(day) || day < 1 || day > DAYS[month - 1]) {
        return { ok: false, error: "That birthday isn't a real date." };
      }
      out.birthday = { month, day };
    }
  }
  if (p.ageChecked !== undefined) {
    if (typeof p.ageChecked !== "boolean") return { ok: false, error: "ID checked is yes or no." };
    out.ageChecked = p.ageChecked;
  }
  if (p.blocked !== undefined) {
    if (typeof p.blocked !== "boolean") return { ok: false, error: "Blocked is yes or no." };
    out.blocked = p.blocked;
  }
  if (p.blockedReason !== undefined) {
    if (typeof p.blockedReason !== "string") return { ok: false, error: "The reason must be text." };
    const r = oneLine(p.blockedReason);
    if ([...r].length > MAX_BLOCK_REASON) return { ok: false, error: `The reason can be at most ${MAX_BLOCK_REASON} characters.` };
    out.blockedReason = r;
  }
  if (!Object.keys(out).length) return { ok: false, error: "Nothing to save." };
  return { ok: true, value: out };
}

/** Points added (or taken, below zero) by staff, with an optional note. */
export function cleanPointsChange(raw: unknown): EditResult<{ points: number; note: string }> {
  const p = (raw ?? {}) as { points?: unknown; note?: unknown };
  const points = Number(p.points);
  if (!Number.isInteger(points) || points === 0 || Math.abs(points) > MAX_POINTS_STEP) {
    return { ok: false, error: `Points: a whole number from -${MAX_POINTS_STEP} to ${MAX_POINTS_STEP}, not 0.` };
  }
  if (p.note !== undefined && typeof p.note !== "string") return { ok: false, error: "The note must be text." };
  const note = oneLine(typeof p.note === "string" ? p.note : "");
  if ([...note].length > MAX_POINTS_NOTE) return { ok: false, error: `The note can be at most ${MAX_POINTS_NOTE} characters.` };
  return { ok: true, value: { points, note } };
}
