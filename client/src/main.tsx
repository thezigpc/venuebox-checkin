import React from "react";
import ReactDOM from "react-dom/client";
import { ErrorBoundary, OnScreenKeyboard } from "@bargames/gamekit/client";
import { basePath } from "@bargames/sdk/client";
import { KioskPage } from "./pages/KioskPage";
import { AdminPage } from "./pages/AdminPage";
import { CounterPage } from "./pages/CounterPage";
import "./index.css";

// One page per path (bargames.json routes: table "/kiosk", admin "/admin").
// Under a prefix (SDK 0.10.0) the page is at /checkin/kiosk: drop the prefix before matching.
const base = basePath();
const bare = base && (location.pathname === base || location.pathname.startsWith(base + "/")) ? location.pathname.slice(base.length) : location.pathname;
const path = bare.replace(/\/+$/, "") || "/";
const isKiosk = path === "/kiosk";
// "/" is a patron's own phone: the same check-in, when staff allow phones at the venue.
const PhonePage = () => <KioskPage phone />;
// "/counter": the staff's live screen (a tablet behind the counter).
const Page = isKiosk ? KioskPage : path === "/admin" ? AdminPage : path === "/counter" ? CounterPage : PhonePage;

function CrashScreen({ reload }: { reload: () => void }) {
  // Nobody at a kiosk should have to fix it: try again on its own.
  if (isKiosk) setTimeout(() => location.reload(), 10_000);
  return (
    <div className="page center">
      <h1>Something broke</h1>
      <p className="muted">{isKiosk ? "One moment…" : "Reloading usually fixes it."}</p>
      <button className="primary" onClick={reload}>
        Reload
      </button>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <ErrorBoundary fallback={(_error, reload) => <CrashScreen reload={reload} />}>
      <Page />
    </ErrorBoundary>
    {/* Kit 0.10: big keys under a focused field on touchscreens with no keyboard of their own
        (the box's touch screens, venue clients in touch mode). Hidden on phones, tablets, PCs.
        The kiosk's phone keypad is its own; this is for the first-name field and the staff page. */}
    <OnScreenKeyboard />
  </React.StrictMode>,
);
