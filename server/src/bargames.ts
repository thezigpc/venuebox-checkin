// The app's single connection to a Bar Games box (see BARGAMES.md).
//
// Off a box (no BG_CORE_URL / BG_GAME_TOKEN env) every call here is a no-op: that's
// guaranteed by the SDK. An app has no rooms; what the box gets from check-in is one event
// per new visit, so Tonight and Home Assistant can count arrivals.

import { createBarGames, type BarGames } from "@bargames/sdk/server";
import { log } from "@bargames/gamekit/server";

/**
 * Sent on every new visit with { visit, firstVisit }: never a phone number or a name.
 * SDK 0.20.0 is planned to add `checked_in` as a standard event; switch to it then (custom
 * events have to start with "x-" until it does).
 */
export const CHECKED_IN_EVENT = "x-checkin-checked-in";

export function makeBarGames(opts: { coreUrl?: string; token?: string; defaultName: string }): BarGames {
  const bg = createBarGames({ gameId: "checkin", defaultName: opts.defaultName, coreUrl: opts.coreUrl, token: opts.token });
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
