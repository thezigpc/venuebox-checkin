// The app's single connection to a Bar Games box (see BARGAMES.md).
//
// Off a box (no BG_CORE_URL / BG_GAME_TOKEN env) every call here is a no-op: that's
// guaranteed by the SDK. An app has no rooms; what the box gets from check-in is one event
// per new visit, so Tonight and Home Assistant can count arrivals.

import { venueOpen as openAt } from "@bargames/sdk";
import { createBarGames, type BarGames } from "@bargames/sdk/server";
import { log } from "@bargames/gamekit/server";

/** Sent on every new visit with { visit, firstVisit }: never a phone number or a name. A standard event since SDK 0.20.0. */
export const CHECKED_IN_EVENT = "checked_in";

export function makeBarGames(opts: { coreUrl?: string; token?: string; defaultName: string; venueTtlMs?: number }): BarGames {
  const bg = createBarGames({ gameId: "checkin", defaultName: opts.defaultName, coreUrl: opts.coreUrl, token: opts.token, venueTtlMs: opts.venueTtlMs });
  bg.setStatusProvider(() => ({ rooms: [] }));
  return bg;
}

/** The venue's name for the app on a box; null standalone or when the box can't be reached. */
export async function venueName(bg: BarGames): Promise<string | null> {
  if (!bg.connected) return null;
  try {
    return (await bg.venue()).game.displayName || null;
  } catch (err) {
    log.warn("bargames", "venue context unavailable", { err: String(err) });
    return null;
  }
}

/** The venue's IANA time zone on a box (for "today"); undefined standalone: the server's own. */
export async function venueTimeZone(bg: BarGames): Promise<string | undefined> {
  if (!bg.connected) return undefined;
  try {
    return (await bg.venue()).venue.timezone || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether the venue is open at `at`, by the business hours kept in the box admin under Venue
 * (SDK 0.24.0, box 0.35.0; special dates and "tonight: close later" included).
 * `open` is undefined when nobody can say: off a box, a box too old, hours or time zone not
 * set, or the box not answering. Then nothing is closed. `margin`: minutes early and late.
 */
export async function venueOpen(bg: BarGames, at: number, margin?: { before: number; after: number }): Promise<{ hours: "set" | "unset" | "unsupported"; open?: boolean }> {
  if (!bg.connected) return { hours: "unsupported" };
  try {
    const s = openAt((await bg.venue()).venue, at, margin);
    if (s.known) return { hours: "set", open: s.open };
    return { hours: s.why === "not-set" || s.why === "no-timezone" ? "unset" : "unsupported" };
  } catch {
    return { hours: "unsupported" };
  }
}

/** The venue's country (SDK 0.20.0, set in the box admin under Venue); undefined standalone or when it isn't set. */
export async function venueCountry(bg: BarGames): Promise<string | undefined> {
  if (!bg.connected) return undefined;
  try {
    return (await bg.venue()).venue.country || undefined;
  } catch {
    return undefined;
  }
}
