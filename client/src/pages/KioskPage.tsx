// /kiosk: the check-in screen. A patron types their phone number on the big keypad and taps
// Check in; the screen says hello and resets for the next person.
//
// It runs on a touch screen plugged into the box, an iPad at the counter, or a PC: everything
// works by touch alone (and with a real keyboard, when there is one). Nothing about one patron
// is left for the next: the number is cleared on every reset and after 30 s with no taps, and
// nothing is kept in the browser's storage.
//
// Only a screen staff set up as a kiosk gets the keypad (see server/src/kiosks.ts). Any other
// screen says so, and offers staff a place to type a kiosk's setup code.

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { isOnBox, markSharedScreen } from "@bargames/sdk/client";
import { formatTyping, MAX_FIRST_NAME, MAX_TYPED_DIGITS, parsePhone, type CheckInResponse, type KioskState } from "@checkin/shared";
import { ApiError, kioskApi } from "../api";
import { useVenue } from "../useVenue";

/** The number is cleared after this long with no taps. */
const IDLE_MS = 30_000;
/** The welcome stays up this long. */
const WELCOME_MS = 5_000;
const POLL_MS = 30_000;
const SETUP_CODE_DIGITS = 8;

type Welcome = { result: "welcome" | "already"; firstVisit: boolean; visit: number; firstName: string };
type Phase =
  | { kind: "loading" }
  | { kind: "offline" }
  | { kind: "not-kiosk"; message?: string }
  | { kind: "setup" }
  | { kind: "keypad" }
  | { kind: "name"; nameToken: string; welcome: Welcome }
  | { kind: "welcome"; welcome: Welcome };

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
function useWakeLock() {
  useEffect(() => {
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
  }, []);
}

function greeting(w: Welcome): { title: string; line: string } {
  const name = w.firstName ? `, ${w.firstName}` : "";
  if (w.result === "already") return { title: `You're already checked in${name}!`, line: w.visit > 1 ? `Visit ${w.visit}` : "Enjoy your visit" };
  if (w.firstVisit) return { title: `Welcome${name}!`, line: "Thanks for checking in" };
  return { title: `Welcome back${name}!`, line: `Visit ${w.visit}` };
}

export function KioskPage() {
  const venue = useVenue();
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [state, setState] = useState<KioskState | null>(null);
  const [digits, setDigits] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lastTap = useRef(Date.now());
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const digitsRef = useRef(digits);
  digitsRef.current = digits;
  const build = useRef("");

  useWakeLock();
  // A shared screen: the venue's announcement strip and other phone extras stay off it.
  useEffect(() => markSharedScreen(), []);

  const country = state?.country ?? "US";
  const valid = parsePhone(digits, country) !== null;

  /** Back to an empty keypad, for the next person. */
  const reset = useCallback(() => {
    setDigits("");
    setName("");
    setCode("");
    setError("");
    setBusy(false);
    setPhase((p) => (p.kind === "name" || p.kind === "welcome" || p.kind === "keypad" ? { kind: "keypad" } : p.kind === "setup" ? { kind: "not-kiosk" } : p));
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
      if (!s.kiosk) {
        if (p.kind !== "not-kiosk" && p.kind !== "setup") setPhase({ kind: "not-kiosk" });
      } else if (p.kind === "loading" || p.kind === "offline" || p.kind === "not-kiosk" || p.kind === "setup") {
        setPhase({ kind: "keypad" });
      }
    } catch {
      const p = phaseRef.current;
      if (p.kind === "loading") setPhase({ kind: "offline" });
    }
  }, []);

  // On load: a one-time kiosk link (?setup=…) is swapped for the kiosk cookie, and the token
  // is taken out of the address bar and history.
  useEffect(() => {
    let live = true;
    void (async () => {
      const url = new URL(location.href);
      const token = url.searchParams.get("setup");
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
      if (p.kind === "name" || p.kind === "setup" || (p.kind === "keypad" && digitsRef.current)) reset();
    }, 1000);
    return () => {
      window.removeEventListener("pointerdown", tap, true);
      window.removeEventListener("keydown", tap, true);
      clearInterval(timer);
    };
  }, [reset]);

  // The welcome clears itself.
  useEffect(() => {
    if (phase.kind !== "welcome") return;
    const t = setTimeout(reset, WELCOME_MS);
    return () => clearTimeout(t);
  }, [phase, reset]);

  const typeDigit = useCallback((d: string) => {
    setError("");
    if (phaseRef.current.kind === "setup") setCode((c) => (c.length < SETUP_CODE_DIGITS ? c + d : c));
    else setDigits((n) => (n.length < MAX_TYPED_DIGITS ? n + d : n));
  }, []);
  const deleteDigit = useCallback(() => {
    setError("");
    if (phaseRef.current.kind === "setup") setCode((c) => c.slice(0, -1));
    else setDigits((n) => n.slice(0, -1));
  }, []);
  const clearDigits = useCallback(() => {
    setError("");
    setCode("");
    setDigits("");
  }, []);

  const checkIn = useCallback(async () => {
    const number = digitsRef.current;
    if (!number) return;
    setBusy(true);
    setError("");
    let r: CheckInResponse;
    try {
      r = await kioskApi.checkIn(number);
    } catch {
      setBusy(false);
      return setError("Can't reach the server right now. Try again in a moment.");
    }
    setBusy(false);
    if (!r.ok) {
      if (r.code === "not-kiosk") {
        setDigits("");
        return setPhase({ kind: "not-kiosk" });
      }
      return setError(r.error);
    }
    // The number is done with: off the screen and out of memory.
    setDigits("");
    setName("");
    const welcome: Welcome = { result: r.result, firstVisit: r.firstVisit, visit: r.visit, firstName: r.firstName };
    setPhase(r.nameToken ? { kind: "name", nameToken: r.nameToken, welcome } : { kind: "welcome", welcome });
  }, []);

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
      if ((p.kind !== "keypad" && p.kind !== "setup") || e.ctrlKey || e.metaKey || e.altKey) return;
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
      const r = await kioskApi.name(phase.nameToken, typed);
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

  const venueName = isOnBox(venue) ? venue.venue.name : "";
  const logo = isOnBox(venue) ? venue.game.theme.logoUrl : undefined;
  const brand = (
    <div className="k-brand">
      {logo && <img className="k-logo" src={logo} alt="" />}
      {venueName && <div className="k-venue">{venueName}</div>}
    </div>
  );

  if (phase.kind === "loading") return <div className="kiosk k-center" />;

  if (phase.kind === "offline") {
    return (
      <div className="kiosk k-center">
        {brand}
        <h1>Check-in isn't available right now</h1>
        <p className="k-sub">This screen can't reach the server. It will try again by itself.</p>
      </div>
    );
  }

  if (phase.kind === "not-kiosk") {
    return (
      <div className="kiosk k-center">
        {brand}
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
          {brand}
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
    return (
      <form className="kiosk k-center k-name" onSubmit={saveName} autoComplete="off">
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

  if (phase.kind === "welcome") {
    const g = greeting(phase.welcome);
    return (
      <button type="button" className="kiosk k-center k-welcome" onClick={reset} aria-label="Done">
        <div className="k-check" aria-hidden="true">
          ✓
        </div>
        <h1>{g.title}</h1>
        <p className="k-visit">{g.line}</p>
      </button>
    );
  }

  return (
    <div className="kiosk k-split">
      <div className="k-side">
        {brand}
        <h1>Check in</h1>
        <p className="k-sub">Type your phone number</p>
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
      </div>
      <Keypad onDigit={typeDigit} onDelete={deleteDigit} onClear={clearDigits} disabled={busy} />
    </div>
  );
}
