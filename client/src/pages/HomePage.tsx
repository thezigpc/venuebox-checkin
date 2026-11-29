// "/" on a phone that may not check in here: where to check in instead.

import { BackToGames, VenueAnnouncement } from "@bargames/gamekit/client";
import { bgUrl } from "@bargames/sdk/client";
import type { KioskState } from "@checkin/shared";
import { useVenue } from "../useVenue";

export function HomePage({ name, reason }: { name: string; reason?: (KioskState["phone"] & { allowed: false })["reason"] }) {
  const venue = useVenue();
  return (
    <div className="page center home">
      <VenueAnnouncement ctx={venue} />
      <h1>{name}</h1>
      <p className="muted">
        {reason === "closed"
          ? "Check-in on your phone is open during our opening hours."
          : "Check in on the screen at the door or the counter: type your phone number and tap Check in."}
      </p>
      <BackToGames ctx={venue} alsoPlaying={false} />
      <p className="small">
        <a href={bgUrl("/admin")}>Staff</a>
      </p>
    </div>
  );
}
