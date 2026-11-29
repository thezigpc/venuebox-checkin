// /kiosk: the check-in screen. A patron types their phone number on the big keypad and taps
// Check in; the screen says hello and resets for the next person.
//
// It runs on a touch screen plugged into the box, an iPad at the counter, or a PC: everything
// works by touch alone (and with a real keyboard, when there is one). Nothing about one patron
// is left for the next: the number is cleared on every reset and after 30 s with no taps, and
// nothing is kept in the browser's storage.
//
// Only a kiosk gets the keypad: a screen plugged into the box, or a screen staff set up with a
// link or code (see isKiosk in server/src/app.ts). Any other screen says so, and offers staff
// a place to type a kiosk's setup code.
//
// On a box that keeps the members, a member may have a PIN (asked for after the number), and
// the welcome offers two things: set a PIN, and link their phone (a QR to scan).
//
// The same page is "/" on a patron's own phone (`phone`): when staff turned phone check-in on
// and the phone is at the venue, it gets the keypad too (see phoneState in server/src/app.ts).
// There the welcome stays until they tap Done, and "link my phone" opens the link itself.
//
// Staff choose the look: the keypad alone, or slides (their posters: the week's events, offers)
// beside it, left or right. The slides keep turning through a whole check-in; with none
// uploaded, that side shows the logo large. Phones and upright screens always get the keypad
// alone.

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { BackToGames } from "@bargames/gamekit/client";
import { isOnBox, markSharedScreen } from "@bargames/sdk/client";
import { formatTyping, isPin, MAX_FIRST_NAME, MAX_PIN, MAX_TYPED_DIGITS, MIN_PIN, parsePhone, type CheckInResponse, type KioskState } from "@checkin/shared";
import { ApiError, kioskApi, logoUrl, slideUrl } from "../api";
import { Qr } from "../Qr";
import { useVenue } from "../useVenue";
import { HomePage } from "./HomePage";

/** The number is cleared after this long with no taps. */
const IDLE_MS = 30_000;
/** The welcome stays up this long; longer when it offers something to tap. */
const WELCOME_MS = 5_000;
const WELCOME_WITH_OFFERS_MS = 9_000;
const POLL_MS = 30_000;
const SETUP_CODE_DIGITS = 8;

type Welcome = {
  result: "welcome" | "already";
  firstVisit: boolean;
  visit: number;
  firstName: string;
  /** This check-in's token: what the offers below are allowed with. */
  token: string;
  canSetPin: boolean;
  canLinkPhone: boolean;
  /** A line under the greeting ("Your PIN is saved"). */
  note?: string;
};
type Phase =
  | { kind: "loading" }
  | { kind: "offline" }
  | { kind: "not-kiosk"; message?: string }
  | { kind: "setup" }
  | { kind: "keypad" }
  /** The member has a PIN: the number waits here (in memory only) while they type it. */
  | { kind: "pin"; number: string }
  | { kind: "name"; welcome: Welcome }
  | { kind: "welcome"; welcome: Welcome }
  /** Choosing a PIN: typed twice. */
  | { kind: "newpin"; welcome: Welcome; first?: string }
  | { kind: "link"; welcome: Welcome; url: string };

const PIN_PHASES = ["pin", "newpin"];
/** Phases that belong to one patron: all of them end at an empty keypad. */
const PATRON_PHASES = ["keypad", "pin", "name", "welcome", "newpin", "link"];

function Keypad({ onDigit, onDelete, onClear, disabled }: { onDigit: (d: string) => void; onDelete: () => void; onClear: () => void; disabled?: boolean }) {
  return (
    <div className="keypad" role="group" aria-label="Number pad">
      {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
        <button type="button" key={d} className="key" disabled={disabled} onClick={() => onDigit(d)}>
          {d}
        </button>
      ))}
      <button type="button" className="key key-word" disabled={disabled} onClick={onClear}>
        Clear
      </button>
      <button type="button" className="key" disabled={disabled} onClick={() => onDigit("0")}>
        0
      </button>
      <button type="button" className="key key-word" disabled={disabled} onClick={onDelete} aria-label="Delete the last digit">
        ⌫
      </button>
    </div>
  );
}

/** Keeps the screen on while the page shows (a kiosk must not go to sleep). */
function useWakeLock(on: boolean) {
  useEffect(() => {
    if (!on) return;
    type Sentinel = { release(): Promise<void> };
    const nav = navigator as Navigator & { wakeLock?: { request(t: "screen"): Promise<Sentinel> } };
    let lock: Sentinel | undefined;
    const wake = () => {
      if (document.visibilityState !== "visible" || !nav.wakeLock) return;
      nav.wakeLock.request("screen").then(
        (l) => (lock = l),
        () => undefined,
      );
    };
    wake();
    document.addEventListener("visibilitychange", wake);
    return () => {
      document.removeEventListener("visibilitychange", wake);
      void lock?.release().catch(() => undefined);
    };
  }, [on]);
}

/** Wide enough for slides beside the keypad. */
function useLandscape(): boolean {
  const query = "(min-aspect-ratio: 5/4)";
  const [wide, setWide] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const on = () => setWide(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return wide;
}

/** The slides, one after another with a fade. With none, the logo and the venue's name, large. */
function Slides({ ids, seconds, side, logo, name }: { ids: string[]; seconds: number; side: "left" | "right"; logo?: string; name: string }) {
  const [n, setN] = useState(0);
  const key = ids.join(",");
  useEffect(() => {
    // Every slide is fetched once now, so a change never waits on the network.
    for (const id of ids) new Image().src = slideUrl(id);
    setN(0);
    if (ids.length < 2) return;
    const t = setInterval(() => setN((v) => v + 1), seconds * 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, seconds]);
  if (!ids.length) {
    return (
      <div className={`k-slides k-slides-${side} k-slides-brand`} aria-hidden="true">
        {logo && <img className="k-big-logo" src={logo} alt="" />}
        {name && <div className="k-big-name">{name}</div>}
      </div>
    );
  }
  // The one before stays underneath while the new one fades in over it.
  const shown = ids.length > 1 && n > 0 ? [n - 1, n] : [n];
  return (
    <div className={`k-slides k-slides-${side}`} aria-hidden="true">
      {shown.map((i) => {
        const url = slideUrl(ids[i % ids.length]);
        return (
          <div key={i} className={`k-slide${i === n && n > 0 ? " is-new" : ""}`}>
            <img className="k-slide-fill" src={url} alt="" />
            <img className="k-slide-img" src={url} alt="" />
          </div>
        );
      })}
    </div>
  );
}

function greeting(w: Welcome): { title: string; line: string } {
  const name = w.firstName ? `, ${w.firstName}` : "";
  if (w.result === "already") return { title: `You're already checked in${name}!`, line: w.visit > 1 ? `Visit ${w.visit}` : "Enjoy your visit" };
  if (w.firstVisit) return { title: `Welcome${name}!`, line: "Thanks for checking in" };
  return { title: `Welcome back${name}!`, line: `Visit ${w.visit}` };
}

export function KioskPage({ phone = false }: { phone?: boolean }) {
  const venue = useVenue();
  /** Back from the link that made this phone the member's. */
  const [linked] = useState(() => phone && new URLSearchParams(location.search).get("linked") === "1");
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [state, setState] = useState<KioskState | null>(null);
  const [digits, setDigits] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lastTap = useRef(Date.now());
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const digitsRef = useRef(digits);
  digitsRef.current = digits;
  const build = useRef("");

  useWakeLock(!phone);
  // A shared screen: the venue's announcement strip and other phone extras stay off it.
  useEffect(() => {
    if (!phone) markSharedScreen();
    else if (linked) history.replaceState(null, "", location.pathname);
  }, [phone, linked]);

  const country = state?.country ?? "US";
  const valid = parsePhone(digits, country) !== null;

  /** Back to an empty keypad, for the next person. */
  const reset = useCallback(() => {
    // The check-in is over: its token stops working, so the next person can't use it.
    const p = phaseRef.current;
    if ("welcome" in p) void kioskApi.done(p.welcome.token).catch(() => undefined);
    setDigits("");
    setName("");
    setCode("");
    setPin("");
    setError("");
    setBusy(false);
    setPhase((p) => (PATRON_PHASES.includes(p.kind) ? { kind: "keypad" } : p.kind === "setup" ? { kind: "not-kiosk" } : p));
  }, []);

  /** Asks the server what this screen is. Leaves a patron mid-check-in alone. */
  const refresh = useCallback(async (renew = false) => {
    try {
      const s = await kioskApi.me(renew);
      setState(s);
      document.title = s.gameName;
      const p = phaseRef.current;
      const idle = p.kind === "keypad" && !digitsRef.current;
      // A new client build: pick it up while nobody is using the screen.
      if (build.current && build.current !== s.build && (idle || p.kind === "not-kiosk")) return location.reload();
      build.current ||= s.build;
      if (phone ? !s.phone.allowed : !s.kiosk) {
        if (p.kind !== "not-kiosk" && p.kind !== "setup") setPhase({ kind: "not-kiosk" });
      } else if (p.kind === "loading" || p.kind === "offline" || p.kind === "not-kiosk" || p.kind === "setup") {
        setPhase({ kind: "keypad" });
      }
    } catch {
      const p = phaseRef.current;
      if (p.kind === "loading") setPhase({ kind: "offline" });
    }
  }, [phone]);

  // On load: a one-time kiosk link (?setup=…) is swapped for the kiosk cookie, and the token
  // is taken out of the address bar and history.
  useEffect(() => {
    let live = true;
    void (async () => {
      const url = new URL(location.href);
      const token = phone ? null : url.searchParams.get("setup");
      let message: string | undefined;
      if (token) {
        url.searchParams.delete("setup");
        history.replaceState(null, "", url.pathname + url.search);
        try {
          await kioskApi.claim({ token });
        } catch (err) {
          message = err instanceof ApiError && err.status ? err.message : "Couldn't reach the server to set this kiosk up. Open the link again.";
        }
      }
      if (!live) return;
      await refresh(true);
      if (live && message && phaseRef.current.kind === "not-kiosk") setPhase({ kind: "not-kiosk", message });
    })();
    const poll = setInterval(() => void refresh(), POLL_MS);
    return () => {
      live = false;
      clearInterval(poll);
    };
  }, [refresh]);

  // 30 s with no taps: forget whatever was typed.
  useEffect(() => {
    const tap = () => (lastTap.current = Date.now());
    window.addEventListener("pointerdown", tap, true);
    window.addEventListener("keydown", tap, true);
    const timer = setInterval(() => {
      if (Date.now() - lastTap.current < IDLE_MS) return;
      const p = phaseRef.current;
      if (["name", "setup", "pin", "newpin", "link"].includes(p.kind) || (p.kind === "keypad" && digitsRef.current)) reset();
    }, 1000);
    return () => {
      window.removeEventListener("pointerdown", tap, true);
      window.removeEventListener("keydown", tap, true);
      clearInterval(timer);
    };
  }, [reset]);

  // The welcome clears itself.
  useEffect(() => {
    // On their own phone there is no next person: it stays until they tap Done.
    if (phase.kind !== "welcome" || phone) return;
    const offers = phase.welcome.canSetPin || phase.welcome.canLinkPhone;
    const t = setTimeout(reset, offers ? WELCOME_WITH_OFFERS_MS : WELCOME_MS);
    return () => clearTimeout(t);
  }, [phase, reset, phone]);

  const typeDigit = useCallback((d: string) => {
    setError("");
    const kind = phaseRef.current.kind;
    if (kind === "setup") setCode((c) => (c.length < SETUP_CODE_DIGITS ? c + d : c));
    else if (PIN_PHASES.includes(kind)) setPin((v) => (v.length < MAX_PIN ? v + d : v));
    else setDigits((n) => (n.length < MAX_TYPED_DIGITS ? n + d : n));
  }, []);
  const deleteDigit = useCallback(() => {
    setError("");
    const kind = phaseRef.current.kind;
    if (kind === "setup") setCode((c) => c.slice(0, -1));
    else if (PIN_PHASES.includes(kind)) setPin((v) => v.slice(0, -1));
    else setDigits((n) => n.slice(0, -1));
  }, []);
  const clearDigits = useCallback(() => {
    setError("");
    setCode("");
    setPin("");
    if (!PIN_PHASES.includes(phaseRef.current.kind)) setDigits("");
  }, []);

  /** Checks the typed number in; `withPin` when the member's PIN was just typed. */
  const checkIn = useCallback(async (withPin?: string) => {
    const p = phaseRef.current;
    const number = p.kind === "pin" ? p.number : digitsRef.current;
    if (!number) return;
    setBusy(true);
    setError("");
    let r: CheckInResponse;
    try {
      r = await kioskApi.checkIn(number, withPin);
    } catch {
      setBusy(false);
      return setError("Can't reach the server right now. Try again in a moment.");
    }
    setBusy(false);
    setPin("");
    if (!r.ok) {
      if (r.code === "not-kiosk" || r.code === "closed") {
        setDigits("");
        setPhase({ kind: "not-kiosk" });
        return void refresh();
      }
      if (r.code === "pin-needed") {
        // The number leaves the screen; it's held only until the PIN is typed.
        setDigits("");
        return setPhase({ kind: "pin", number });
      }
      return setError(r.error);
    }
    // The number is done with: off the screen and out of memory.
    setDigits("");
    setName("");
    const welcome: Welcome = { result: r.result, firstVisit: r.firstVisit, visit: r.visit, firstName: r.firstName, token: r.token, canSetPin: r.canSetPin, canLinkPhone: r.canLinkPhone };
    setPhase(r.askName ? { kind: "name", welcome } : { kind: "welcome", welcome });
  }, [refresh]);

  /** Choosing a PIN: the first time it's remembered, the second time it has to match. */
  const choosePin = useCallback(async () => {
    const p = phaseRef.current;
    if (p.kind !== "newpin" || !isPin(pin)) return;
    if (p.first === undefined) {
      setPin("");
      return setPhase({ ...p, first: pin });
    }
    if (p.first !== pin) {
      setPin("");
      setError("Those two didn't match. Start again.");
      return setPhase({ kind: "newpin", welcome: p.welcome });
    }
    setBusy(true);
    setError("");
    try {
      await kioskApi.setPin(p.welcome.token, pin);
      setPhase({ kind: "welcome", welcome: { ...p.welcome, canSetPin: false, note: "Your PIN is saved. You'll need it next time." } });
    } catch (err) {
      setPhase({ kind: "welcome", welcome: { ...p.welcome, canSetPin: false, note: err instanceof ApiError && err.status ? err.message : "The PIN couldn't be saved. Try next time." } });
    } finally {
      setPin("");
      setBusy(false);
    }
  }, [pin]);

  const linkPhone = useCallback(async () => {
    const p = phaseRef.current;
    if (p.kind !== "welcome") return;
    setBusy(true);
    try {
      const r = await kioskApi.link(p.welcome.token);
      // Their own phone: no code to scan, it opens the link and comes straight back.
      if (phone) return location.assign(r.url);
      setPhase({ kind: "link", welcome: p.welcome, url: r.url });
    } catch (err) {
      setPhase({ kind: "welcome", welcome: { ...p.welcome, canLinkPhone: false, note: err instanceof ApiError && err.status ? err.message : "Linking a phone isn't available right now." } });
    } finally {
      setBusy(false);
    }
  }, [phone]);

  const claimCode = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      await kioskApi.claim({ code });
      setCode("");
      await refresh(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn't work.");
    } finally {
      setBusy(false);
    }
  }, [code, refresh]);

  // A real keyboard works too (a PC at the counter): digits, Backspace, Enter, Escape.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const p = phaseRef.current;
      if (!["keypad", "setup", "pin", "newpin"].includes(p.kind) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^[0-9]$/.test(e.key)) typeDigit(e.key);
      else if (e.key === "Backspace") deleteDigit();
      else if (e.key === "Escape") clearDigits();
      else if (e.key === "Enter") document.querySelector<HTMLButtonElement>(".kiosk .go")?.click();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [typeDigit, deleteDigit, clearDigits]);

  const saveName = async (e: FormEvent) => {
    e.preventDefault();
    if (phase.kind !== "name") return;
    const typed = name.trim();
    if (!typed) return setPhase({ kind: "welcome", welcome: phase.welcome });
    setBusy(true);
    setError("");
    try {
      const r = await kioskApi.name(phase.welcome.token, typed);
      setName("");
      setPhase({ kind: "welcome", welcome: { ...phase.welcome, firstName: r.firstName } });
    } catch (err) {
      // Too slow (the offer ran out) or offline: they're checked in either way.
      if (err instanceof ApiError && err.status === 400) setError(err.message);
      else setPhase({ kind: "welcome", welcome: phase.welcome });
    } finally {
      setBusy(false);
    }
  };

  const look = state?.look;
  const venueName = look?.showName === false ? "" : isOnBox(venue) ? venue.venue.name : "";
  // The logo uploaded in Check-in, else the venue's own (box admin, Branding).
  const logo = look?.showLogo === false ? undefined : look?.logo ? logoUrl(look.logo) : isOnBox(venue) ? venue.game.theme.logoUrl : undefined;
  const wide = useLandscape();
  const slideIds = look?.slides ?? [];
  const side = look?.layout === "slides-right" ? "right" : "left";
  const slidesOn = !phone && wide && !!look && look.layout !== "keypad" && (slideIds.length > 0 || !!logo || !!venueName);
  /** With slides the patron's side is a narrower panel, laid out like an upright screen. */
  const kc = slidesOn ? `kiosk k-panel k-panel-${side === "left" ? "right" : "left"}` : "kiosk";
  const frame = (content: ReactNode) => (
    <>
      {slidesOn && <Slides ids={slideIds} seconds={look.slideSeconds} side={side} logo={logo} name={venueName} />}
      {content}
    </>
  );
  // With no slides that side already shows the logo and name, large.
  const fullBrand = (
    <div className="k-brand">
      {logo && <img className="k-logo" src={logo} alt="" />}
      {venueName && <div className="k-venue">{venueName}</div>}
    </div>
  );
  const brand = slidesOn && !slideIds.length ? null : fullBrand;

  if (phase.kind === "loading") return <div className="kiosk k-center" />;

  // A phone that may not check in here: where to check in instead.
  if (phone && (phase.kind === "not-kiosk" || phase.kind === "offline" || phase.kind === "setup")) {
    return <HomePage name={state?.gameName ?? "Check-in"} reason={state && !state.phone.allowed ? state.phone.reason : undefined} />;
  }

  if (phase.kind === "offline") {
    return (
      <div className="kiosk k-center">
        {fullBrand}
        <h1>Check-in isn't available right now</h1>
        <p className="k-sub">This screen can't reach the server. It will try again by itself.</p>
      </div>
    );
  }

  if (phase.kind === "not-kiosk") {
    return (
      <div className="kiosk k-center">
        {fullBrand}
        <h1>This screen isn't set up as a check-in kiosk</h1>
        <p className="k-sub">
          Staff: open Check-in's settings, choose <strong>Add a kiosk</strong>, then open its link on this screen or enter its code here.
        </p>
        {phase.message && <p className="k-error">{phase.message}</p>}
        <button
          type="button"
          className="k-button"
          onClick={() => {
            setCode("");
            setError("");
            setPhase({ kind: "setup" });
          }}
        >
          Enter setup code
        </button>
      </div>
    );
  }

  if (phase.kind === "setup") {
    return (
      <div className="kiosk k-split">
        <div className="k-side">
          {fullBrand}
          <h1>Kiosk setup code</h1>
          <div className="k-number k-code" aria-live="polite">
            {code ? code.replace(/(\d{4})(\d+)/, "$1 $2") : <span className="k-placeholder">8 digits</span>}
          </div>
          <p className="k-error" role="alert">
            {error}
          </p>
          <button type="button" className="k-button go" disabled={busy || code.length !== SETUP_CODE_DIGITS} onClick={() => void claimCode()}>
            {busy ? "Checking…" : "Set up this screen"}
          </button>
          <button type="button" className="k-link" onClick={reset}>
            Cancel
          </button>
        </div>
        <Keypad onDigit={typeDigit} onDelete={deleteDigit} onClear={clearDigits} disabled={busy} />
      </div>
    );
  }

  if (phase.kind === "name") {
    return frame(
      <form className={`${kc} k-center k-name`} onSubmit={saveName} autoComplete="off">
        <h1>You're checked in!</h1>
        <p className="k-sub">What's your first name? (You can skip this.)</p>
        <input
          className="k-input"
          type="text"
          name="checkin-first-name"
          aria-label="First name"
          placeholder="First name"
          value={name}
          maxLength={MAX_FIRST_NAME}
          onChange={(e) => {
            setName(e.target.value);
            setError("");
          }}
          autoFocus
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="words"
          spellCheck={false}
          enterKeyHint="done"
        />
        <p className="k-error" role="alert">
          {error}
        </p>
        <div className="k-row">
          <button type="submit" className="k-button go" disabled={busy}>
            {name.trim() ? "Done" : "Skip"}
          </button>
        </div>
      </form>
    );
  }

  if (phase.kind === "pin" || phase.kind === "newpin") {
    const choosing = phase.kind === "newpin";
    const again = choosing && phase.first !== undefined;
    return frame(
      <div className={`${kc} k-split`}>
        <div className="k-side">
          {brand}
          <h1>{!choosing ? "Enter your PIN" : again ? "Type it once more" : "Choose a PIN"}</h1>
          <p className="k-sub">{choosing ? `${MIN_PIN} to ${MAX_PIN} digits. Nobody can check in as you without it.` : "This number has a PIN."}</p>
          <div className="k-number k-pin" aria-live="polite" aria-label={`${pin.length} digits typed`}>
            {pin ? "•".repeat(pin.length) : <span className="k-placeholder">PIN</span>}
          </div>
          <p className="k-error" role="alert">
            {error}
          </p>
          <button type="button" className="k-button go" disabled={busy || !isPin(pin)} onClick={() => void (choosing ? choosePin() : checkIn(pin))}>
            {busy ? "One moment…" : !choosing ? "Check in" : again ? "Save my PIN" : "Next"}
          </button>
          <button type="button" className="k-link" onClick={choosing ? () => (setPin(""), setError(""), setPhase({ kind: "welcome", welcome: phase.welcome })) : reset}>
            Cancel
          </button>
          {!choosing && <p className="k-fine">Forgotten it? Ask our staff.</p>}
        </div>
        <Keypad onDigit={typeDigit} onDelete={deleteDigit} onClear={clearDigits} disabled={busy} />
      </div>
    );
  }

  if (phase.kind === "link") {
    return frame(
      <div className={`${kc} k-center k-linkphone`}>
        <h1>Scan this with your phone's camera</h1>
        <Qr url={phase.url} className="k-qr" />
        <p className="k-sub">Your phone will be yours here: games and apps will know you. The code works once.</p>
        <button type="button" className="k-button go" onClick={reset}>
          Done
        </button>
      </div>
    );
  }

  if (phase.kind === "welcome") {
    const w = phase.welcome;
    const g = greeting(w);
    return frame(
      <div className={`${kc} k-center k-welcome`}>
        <div className="k-check" aria-hidden="true">
          ✓
        </div>
        <h1>{g.title}</h1>
        <p className="k-visit">{g.line}</p>
        {w.note && <p className="k-sub">{w.note}</p>}
        <div className="k-row k-offers">
          {w.canLinkPhone && (
            <button type="button" className="k-button k-quiet" disabled={busy} onClick={() => void linkPhone()}>
              {phone ? "Remember this phone" : "Link my phone"}
            </button>
          )}
          {w.canSetPin && (
            <button type="button" className="k-button k-quiet" disabled={busy} onClick={() => (setPin(""), setError(""), setPhase({ kind: "newpin", welcome: w }))}>
              Set a PIN
            </button>
          )}
          <button type="button" className="k-button go" onClick={reset}>
            Done
          </button>
        </div>
        {phone && <BackToGames ctx={venue} alsoPlaying={false} />}
      </div>
    );
  }

  return frame(
    <div className={`${kc} k-split`}>
      <div className="k-side">
        {brand}
        <h1>Check in</h1>
        <p className="k-sub">{linked ? "This phone is yours here now. Type your number to check in." : "Type your phone number"}</p>
        <div className={`k-number${digits.length > 12 ? " is-long" : ""}`} aria-live="polite" aria-label="Your phone number">
          {digits ? formatTyping(digits, country) : <span className="k-placeholder">Phone number</span>}
        </div>
        <p className="k-error" role="alert">
          {error}
        </p>
        <button type="button" className="k-button go" disabled={busy || !valid} onClick={() => void checkIn()}>
          {busy ? "Checking in…" : "Check in"}
        </button>
        <p className="k-fine">We keep your number to count your visits. Ask our staff to remove it at any time.</p>
        {phone && <BackToGames ctx={venue} alsoPlaying={false} />}
      </div>
      <Keypad onDigit={typeDigit} onDelete={deleteDigit} onClear={clearDigits} disabled={busy} />
    </div>
  );
}
