// "/": nothing to do here on a phone. Check-in happens on the venue's kiosk.

import { useEffect, useState } from "react";
import { BackToGames, VenueAnnouncement } from "@bargames/gamekit/client";
import { bgUrl } from "@bargames/sdk/client";
import { api } from "../api";
import { useVenue } from "../useVenue";

export function HomePage() {
  const venue = useVenue();
  const [name, setName] = useState("Check-in");
  useEffect(() => {
    void api
      .config()
      .then((c) => {
        setName(c.gameName);
        document.title = c.gameName;
      })
      .catch(() => undefined);
  }, []);
  return (
    <div className="page center home">
      <VenueAnnouncement ctx={venue} />
      <h1>{name}</h1>
      <p className="muted">Check in on the screen at the door or the counter: type your phone number and tap Check in.</p>
      <BackToGames ctx={venue} alsoPlaying={false} />
      <p className="small">
        <a href={bgUrl("/admin")}>Staff</a>
      </p>
    </div>
  );
}
