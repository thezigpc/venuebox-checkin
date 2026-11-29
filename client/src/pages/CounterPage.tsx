// /counter: the staff's live screen (a tablet behind the counter, beside the check-in kiosk).
//
// Each check-in shows up the moment it happens (long polling /api/admin/live), and that
// member's record opens beside it: visits, points, tags, the staff note. Staff change it there
// and then: names, a note, tags, birthday, ID checked, points, blocked, a forgotten PIN.
//
// Like the staff page it's behind the staff sign-in, and numbers are masked: "Show contact"
// reveals one for 20 seconds (logged on the server). A new check-in never throws away an edit
// in progress: it waits in a banner until the edit is saved or dropped.

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { bgUrl } from "@bargames/sdk/client";
import {
  MAX_BLOCK_REASON,
  MAX_FIRST_NAME,
  MAX_NICKNAME,
  MAX_NOTE,
  MAX_POINTS_NOTE,
  MAX_TAGS,
  cleanTag,
  type LiveEvent,
  type MemberEdit,
  type StaffMember,
  type StaffMemberDetail,
  type Today,
} from "@checkin/shared";
import { api, ApiError, counterApi } from "../api";
import { StaffGate, type Staff } from "../StaffGate";
import { useWakeLock } from "../wakeLock";

const REVEAL_MS = 20_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const day = (iso: string) => new Date(iso).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const shownName = (m: { firstName: string; nickname?: string }) => m.nickname || m.firstName || "No name yet";

type Run = <T>(fn: () => Promise<T>) => Promise<T | undefined>;

/** A short two-note chime for a new check-in (staff turn it on: browsers need a tap first). */
function chime() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    [660, 880].forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.16);
      g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + i * 0.16 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.16 + 0.3);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + i * 0.16);
      o.stop(ctx.currentTime + i * 0.16 + 0.32);
    });
    setTimeout(() => void ctx.close(), 1000);
  } catch {
    /* no sound, no harm */
  }
}

// ------------------------------------------------------------------ the member's record
interface Form {
  firstName: string;
  nickname: string;
  note: string;
  tags: string[];
  bMonth: string;
  bDay: string;
  blockedReason: string;
}
const formOf = (d: StaffMemberDetail): Form => ({
  firstName: d.firstName,
  nickname: d.nickname ?? "",
  note: d.note,
  tags: d.tags,
  bMonth: d.birthday ? String(d.birthday.month) : "",
  bDay: d.birthday ? String(d.birthday.day) : "",
  blockedReason: d.blockedReason,
});
const sameForm = (a: Form, b: Form) => JSON.stringify(a) === JSON.stringify(b);

function MemberPanel({ detail, run, onSaved, onDirty, onGone, canReveal }: { detail: StaffMemberDetail; run: Run; onSaved: (d: StaffMemberDetail) => void; onDirty: (dirty: boolean) => void; onGone: () => void; canReveal: boolean }) {
  const [form, setForm] = useState<Form>(() => formOf(detail));
  const [tag, setTag] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [contact, setContact] = useState("");
  const [pts, setPts] = useState("");
  const [ptsNote, setPtsNote] = useState("");
  const [asking, setAsking] = useState<"" | "pin" | "block">("");
  const all = detail.editable === "all";
  const dirty = !sameForm(form, formOf(detail)) || tag.trim() !== "";

  // Changed elsewhere (another staff screen, the kiosk's name step): take it, unless mid-edit.
  const base = useRef(detail);
  useEffect(() => {
    if (base.current === detail) return;
    setForm((f) => (sameForm(f, formOf(base.current)) ? formOf(detail) : f));
    base.current = detail;
  }, [detail]);
  useEffect(() => {
    onDirty(dirty);
  }, [dirty, onDirty]);
  useEffect(
    () => () => {
      onDirty(false);
    },
    [onDirty],
  );
  useEffect(() => {
    if (!contact) return;
    const t = setTimeout(() => setContact(""), REVEAL_MS);
    return () => clearTimeout(t);
  }, [contact]);

  const call = async (fn: () => Promise<StaffMemberDetail>) => {
    setSaving(true);
    setError("");
    try {
      const d = await fn();
      onSaved(d);
      return d;
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) onGone();
      else if (err instanceof ApiError && err.status === 401) await run(() => Promise.reject(err));
      else setError(err instanceof Error ? err.message : "That didn't work.");
      return undefined;
    } finally {
      setSaving(false);
    }
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const tags = tag.trim() ? addTag(form.tags, tag) : form.tags;
    if (tags === null) return setError("A tag is a word or two: letters and digits.");
    const edit: MemberEdit = { firstName: form.firstName };
    if (all) {
      Object.assign(edit, { nickname: form.nickname, note: form.note, tags });
      if (!form.bMonth && !form.bDay) edit.birthday = null;
      else if (form.bMonth && form.bDay) edit.birthday = { month: Number(form.bMonth), day: Number(form.bDay) };
      else return setError("Choose the month and the day, or neither.");
      if (detail.blocked && form.blockedReason !== detail.blockedReason) edit.blockedReason = form.blockedReason;
    }
    const d = await call(() => counterApi.editMember(detail.id, edit));
    if (d) {
      setTag("");
      setForm(formOf(d));
    }
  };
  const addTag = (list: string[], raw: string): string[] | null => {
    const t = cleanTag(raw);
    if (!t) return null;
    return list.includes(t) ? list : [...list, t];
  };
  const points = async (n: number, note = "") => {
    const d = await call(() => counterApi.changePoints(detail.id, n, note));
    if (d) {
      setPts("");
      setPtsNote("");
    }
  };
  const quick = async (edit: MemberEdit) => {
    // A switch saves at once, keeping any typing that isn't saved yet.
    const d = await call(() => counterApi.editMember(detail.id, edit));
    if (d) setForm((f) => ({ ...f, blockedReason: d.blockedReason }));
  };
  const set = (k: keyof Form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  return (
    <section className={`card member-panel${detail.blocked ? " is-blocked" : ""}`} aria-label="Member">
      <div className="mp-head">
        <div>
          <h2>{shownName(detail)}</h2>
          <div className="muted">
            {detail.nickname && detail.firstName ? `${detail.firstName} · ` : ""}
            {contact || detail.contactMasked}{" "}
            {canReveal && !contact && detail.contactMasked && (
              <button type="button" className="link" onClick={() => void run(api.reveal.bind(null, detail.id)).then((r) => r && setContact([r.phone, r.email].filter(Boolean).join(" · ")))}>
                Show contact
              </button>
            )}
          </div>
        </div>
        <div className="mp-badges">
          {detail.blocked && <span className="tag is-blocked">Blocked</span>}
          {detail.hasPin && <span className="tag">PIN</span>}
          {detail.ageCheckedAt && <span className="tag">ID checked</span>}
        </div>
      </div>

      <dl className="mp-stats">
        <div>
          <dt>Visits</dt>
          <dd>{detail.visitCount}</dd>
        </div>
        <div>
          <dt>Points</dt>
          <dd>{detail.points}</dd>
        </div>
        <div>
          <dt>Member since</dt>
          <dd>{day(detail.firstSeen)}</dd>
        </div>
        <div>
          <dt>Last visit</dt>
          <dd>{day(detail.lastSeen)}</dd>
        </div>
      </dl>
      {detail.blocked && detail.blockedReason && <p className="warn">Blocked: {detail.blockedReason}</p>}
      {detail.note && <p className="mp-note">{detail.note}</p>}

      <form className="mp-form" onSubmit={save}>
        <div className="mp-row">
          <label>
            First name
            <input type="text" value={form.firstName} maxLength={MAX_FIRST_NAME} onChange={set("firstName")} autoComplete="off" />
          </label>
          <label>
            Nickname
            <input type="text" value={form.nickname} maxLength={MAX_NICKNAME} onChange={set("nickname")} disabled={!all} autoComplete="off" placeholder="What games call them" />
          </label>
        </div>
        <label>
          Staff note
          <textarea value={form.note} maxLength={MAX_NOTE} rows={2} onChange={set("note")} disabled={!all} placeholder="Only staff see this" />
        </label>
        <div className="mp-tags">
          <span className="mp-label">Tags</span>
          {form.tags.map((t) => (
            <button type="button" key={t} className="chip" disabled={!all} onClick={() => setForm({ ...form, tags: form.tags.filter((x) => x !== t) })} aria-label={`Remove the tag ${t}`}>
              {t} ×
            </button>
          ))}
          {all && form.tags.length < MAX_TAGS && (
            <input
              type="text"
              className="tag-input"
              value={tag}
              placeholder="Add a tag"
              maxLength={20}
              onChange={(e) => setTag(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" && e.key !== ",") return;
                e.preventDefault();
                const next = addTag(form.tags, tag);
                if (next) {
                  setForm({ ...form, tags: next });
                  setTag("");
                }
              }}
            />
          )}
        </div>
        <div className="mp-row">
          <label>
            Birthday
            <span className="mp-pair">
              <select value={form.bMonth} onChange={set("bMonth")} disabled={!all} aria-label="Birthday month">
                <option value="">Month</option>
                {MONTHS.map((m, i) => (
                  <option key={m} value={i + 1}>
                    {m}
                  </option>
                ))}
              </select>
              <select value={form.bDay} onChange={set("bDay")} disabled={!all} aria-label="Birthday day">
                <option value="">Day</option>
                {Array.from({ length: 31 }, (_, i) => (
                  <option key={i} value={i + 1}>
                    {i + 1}
                  </option>
                ))}
              </select>
            </span>
          </label>
          {detail.blocked && (
            <label>
              Why they're blocked
              <input type="text" value={form.blockedReason} maxLength={MAX_BLOCK_REASON} onChange={set("blockedReason")} autoComplete="off" />
            </label>
          )}
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="mp-actions">
          <button className="primary" disabled={saving || !dirty}>
            {saving ? "Saving…" : "Save"}
          </button>
          {dirty && (
            <button type="button" onClick={() => (setForm(formOf(detail)), setTag(""), setError(""))}>
              Undo changes
            </button>
          )}
        </div>
        {!all && <p className="muted small">Only the box's members have nicknames, notes, tags, points and the rest. Allow Check-in under Settings → Members in the box admin.</p>}
      </form>

      {all && (
        <>
          <div className="mp-points">
            <span className="mp-label">Points</span>
            {[-5, -1, 1, 5, 10].map((n) => (
              <button type="button" key={n} disabled={saving || (n < 0 && detail.points + n < 0)} onClick={() => void points(n)}>
                {n > 0 ? `+${n}` : `−${-n}`}
              </button>
            ))}
            <span className="mp-pair">
              <input type="text" inputMode="numeric" className="pts" placeholder="±" value={pts} aria-label="Points to add, or take with a minus" onChange={(e) => setPts(e.target.value.replace(/[^0-9-]/g, "").slice(0, 6))} />
              <input type="text" className="pts-note" placeholder="Why (optional)" maxLength={MAX_POINTS_NOTE} value={ptsNote} onChange={(e) => setPtsNote(e.target.value)} />
              <button type="button" disabled={saving || !/^-?\d+$/.test(pts) || Number(pts) === 0} onClick={() => void points(Number(pts), ptsNote)}>
                Apply
              </button>
            </span>
          </div>
          <div className="mp-switches">
            <button type="button" disabled={saving} onClick={() => void quick({ ageChecked: !detail.ageCheckedAt })}>
              {detail.ageCheckedAt ? `ID checked ${day(detail.ageCheckedAt)} · undo` : "Mark ID checked"}
            </button>
            {detail.hasPin &&
              (asking === "pin" ? (
                <span className="confirm">
                  <span>Clear their PIN?</span>
                  <button type="button" className="danger" onClick={() => (setAsking(""), void run(() => counterApi.clearPin(detail.id)).then((r) => r && void counterApi.member(detail.id).then(onSaved)))}>
                    Clear
                  </button>
                  <button type="button" onClick={() => setAsking("")}>
                    Cancel
                  </button>
                </span>
              ) : (
                <button type="button" onClick={() => setAsking("pin")}>
                  Clear PIN
                </button>
              ))}
            {detail.blocked ? (
              <button type="button" disabled={saving} onClick={() => void quick({ blocked: false })}>
                Unblock
              </button>
            ) : asking === "block" ? (
              <span className="confirm">
                <span>Block them? They can't check in.</span>
                <button type="button" className="danger" onClick={() => (setAsking(""), void quick({ blocked: true, blockedReason: form.blockedReason }))}>
                  Block
                </button>
                <button type="button" onClick={() => setAsking("")}>
                  Cancel
                </button>
              </span>
            ) : (
              <button type="button" className="danger" onClick={() => setAsking("block")}>
                Block
              </button>
            )}
          </div>
        </>
      )}

      {(detail.recentVisits.length > 0 || detail.pointsLog.length > 0) && (
        <div className="mp-history">
          {detail.recentVisits.length > 0 && (
            <div>
              <h3>Recent visits</h3>
              <ul>
                {detail.recentVisits.map((v) => (
                  <li key={v.at}>
                    {day(v.at)} {time(v.at)} <span className="muted">· visit {v.visit}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {detail.pointsLog.length > 0 && (
            <div>
              <h3>Points</h3>
              <ul>
                {detail.pointsLog.map((p, i) => (
                  <li key={`${p.at}-${i}`}>
                    <strong className={p.delta < 0 ? "minus" : "plus"}>{p.delta > 0 ? `+${p.delta}` : `−${-p.delta}`}</strong> {p.note ?? ""}{" "}
                    <span className="muted">
                      · {day(p.at)}
                      {p.by !== "staff" && p.by !== "checkin" ? ` · ${p.by}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ the screen
/**
 * `staff`: signed in as staff. Without it this is a box screen staff gave the "counter" view:
 * it can't show a full number or reach the staff page, and `lost` runs when the box takes the
 * view away (a 401).
 */
function Counter({ staff, lost }: { staff?: Staff; lost?: () => void }) {
  const expired = useCallback(() => (staff ? staff.expired() : lost?.()), [staff, lost]);
  const [today, setToday] = useState<Today | null>(null);
  const [latest, setLatest] = useState<{ e: LiveEvent; name: string } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<StaffMemberDetail | null>(null);
  const [waiting, setWaiting] = useState<{ id: string; name: string } | null>(null);
  const [online, setOnline] = useState(true);
  const [notice, setNotice] = useState("");
  const [q, setQ] = useState("");
  const [found, setFound] = useState<StaffMember[] | null>(null);
  const [sound, setSound] = useState(false);
  const dirty = useRef(false);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const soundRef = useRef(sound);
  soundRef.current = sound;
  const latestRef = useRef<string | null>(null);
  latestRef.current = latest?.e.memberId ?? null;

  useWakeLock(true);

  const run: Run = useCallback(
    async (fn) => {
      try {
        return await fn();
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) expired();
        else setNotice(err instanceof Error ? err.message : "That didn't work.");
        return undefined;
      }
    },
    [expired],
  );

  const loadToday = useCallback(async () => {
    const t = await run(counterApi.today);
    if (t) setToday(t);
    return t;
  }, [run]);
  const open = useCallback(
    async (id: string) => {
      setSelected(id);
      setWaiting(null);
      const d = await run(() => counterApi.member(id));
      if (selectedRef.current === id) setDetail(d ?? null);
      return d;
    },
    [run],
  );
  const onDirty = useCallback((d: boolean) => {
    dirty.current = d;
  }, []);

  // First: today's list, and the latest check-in open.
  useEffect(() => {
    document.title = "Check-in: counter";
    void loadToday().then((t) => {
      const first = t?.checkIns[0];
      if (first && !selectedRef.current) void open(first.memberId);
    });
  }, [loadToday, open]);

  // Live: check-ins and changes as they happen.
  useEffect(() => {
    const stop = new AbortController();
    let run = "";
    let after = -1;
    void (async () => {
      while (!stop.signal.aborted) {
        try {
          const f = await counterApi.live(run, after, stop.signal);
          setOnline(true);
          const fresh = f.run === run;
          run = f.run;
          after = f.seq;
          if (!fresh || !f.events.length) continue;
          void loadToday();
          for (const e of f.events) {
            if (e.kind === "checkin") {
              const d = await counterApi.member(e.memberId).catch(() => null);
              const name = d && (d.nickname || d.firstName) ? shownName(d) : "A new member";
              setLatest({ e, name });
              if (soundRef.current) chime();
              if (dirty.current && selectedRef.current !== e.memberId) setWaiting({ id: e.memberId, name });
              else if (d) {
                setSelected(e.memberId);
                setDetail(d);
                setWaiting(null);
              }
            } else if (e.kind === "updated" && e.memberId === latestRef.current) {
              // The name typed at the kiosk after a first visit: the card says it now.
              const d = await counterApi.member(e.memberId).catch(() => null);
              if (d && (d.nickname || d.firstName)) setLatest((l) => (l && l.e.memberId === e.memberId ? { ...l, name: shownName(d) } : l));
              if (d && e.memberId === selectedRef.current && !dirty.current) setDetail(d);
            } else if (e.memberId === selectedRef.current) {
              if (e.kind === "removed") {
                setSelected(null);
                setDetail(null);
              } else if (!dirty.current) {
                const d = await counterApi.member(e.memberId).catch(() => null);
                if (d && selectedRef.current === e.memberId) setDetail(d);
              }
            }
          }
        } catch (err) {
          if (stop.signal.aborted) return;
          if (err instanceof ApiError && err.status === 401) {
            expired();
            return;
          }
          setOnline(false);
          await sleep(3000);
        }
      }
    })();
    return () => stop.abort();
  }, [loadToday, expired]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 6000);
    return () => clearTimeout(t);
  }, [notice]);

  const search = async (e: FormEvent) => {
    e.preventDefault();
    if (!q.trim()) return setFound(null);
    const r = await run(() => counterApi.members(q.trim()));
    if (r) setFound(r.members);
  };

  const list: ReactNode = found ? (
    <section className="card">
      <div className="card-head">
        <h2>Found {found.length}</h2>
        <button type="button" className="link" onClick={() => (setFound(null), setQ(""))}>
          Back to today
        </button>
      </div>
      <ul className="rows counter-rows">
        {found.map((m) => (
          <li key={m.id}>
            <button type="button" className={`row-button${m.id === selected ? " is-on" : ""}`} onClick={() => void open(m.id)}>
              <span className="who">
                {shownName(m)} <span className="muted">{m.contactMasked}</span>
              </span>
              <span className="muted">{m.visitCount} visits</span>
            </button>
          </li>
        ))}
        {!found.length && <li className="muted">Nobody matches.</li>}
      </ul>
    </section>
  ) : (
    <section className="card">
      <div className="card-head">
        <h2>Today</h2>
        <span className="big-count">{today?.count ?? "–"}</span>
      </div>
      <ul className="rows counter-rows">
        {today?.checkIns.map((c) => (
          <li key={`${c.at}-${c.memberId}`}>
            <button type="button" className={`row-button${c.memberId === selected ? " is-on" : ""}`} onClick={() => void open(c.memberId)}>
              <span className="when">{time(c.at)}</span>
              <span className="who">{c.firstName || "No name yet"}</span>
              <span className={c.firstVisit ? "tag is-new" : "muted"}>{c.firstVisit ? "First visit" : `Visit ${c.visit}`}</span>
            </button>
          </li>
        ))}
        {today && !today.checkIns.length && <li className="muted">Nobody yet today.</li>}
      </ul>
    </section>
  );

  return (
    <div className="counter">
      <header className="host-header counter-header">
        <h1>Counter</h1>
        <span className={`live-dot${online ? "" : " is-off"}`}>{online ? "Live" : "Reconnecting…"}</span>
        <form className="counter-search" onSubmit={search} role="search">
          <input type="text" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Last 4 digits or a name" aria-label="Find a member" autoComplete="off" />
          <button>Find</button>
        </form>
        <nav>
          <label className="sound">
            <input type="checkbox" checked={sound} onChange={(e) => (setSound(e.target.checked), e.target.checked && chime())} /> Chime
          </label>
          {staff && <a href={bgUrl("/admin")}>Staff page</a>}
        </nav>
      </header>
      {notice && (
        <div className="notice-bar is-error" role="status">
          <span>{notice}</span>
          <button className="link" onClick={() => setNotice("")} aria-label="Dismiss">
            ×
          </button>
        </div>
      )}
      {waiting && (
        <div className="notice-bar" role="status">
          <span>{waiting.name} just checked in.</span>
          <button type="button" onClick={() => void open(waiting.id)}>
            Show them
          </button>
          <span className="muted small">Your changes here aren't saved yet.</span>
        </div>
      )}
      <div className="counter-grid">
        <div className="counter-left">
          {latest && (
            <button type="button" key={latest.e.seq} className={`card just-in${latest.e.firstVisit ? " is-first" : ""}`} onClick={() => void open(latest.e.memberId)}>
              <span className="muted small">
                Just checked in · {time(latest.e.at)}
                {latest.e.station ? ` · ${latest.e.station}` : ""}
              </span>
              <strong className="just-name">{latest.name}</strong>
              <span className="just-visit">
                {latest.e.result === "already" ? `Already checked in · visit ${latest.e.visit}` : latest.e.firstVisit ? "First visit!" : `Visit ${latest.e.visit}`}
              </span>
            </button>
          )}
          {list}
        </div>
        <div className="counter-right">
          {detail ? (
            <MemberPanel
              key={`${detail.id}`}
              detail={detail}
              run={run}
              canReveal={!!staff}
              onDirty={onDirty}
              onSaved={(d) => {
                setDetail(d);
                void loadToday();
              }}
              onGone={() => {
                setSelected(null);
                setDetail(null);
                setNotice("That member is gone.");
              }}
            />
          ) : (
            <section className="card counter-empty">
              <p className="muted">{selected ? "Loading…" : "The next check-in opens here. Or find a member, or tap one in the list."}</p>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

export function CounterPage(): ReactNode {
  // A box screen staff gave the counter view needs no sign-in; anywhere else, staff sign in.
  const [access, setAccess] = useState<"checking" | "screen" | "staff">("checking");
  const check = useCallback(() => {
    counterApi.me().then(
      (r) => setAccess(r.access === "screen" ? "screen" : "staff"),
      () => setAccess("staff"),
    );
  }, []);
  useEffect(check, [check]);
  if (access === "checking") return <p className="muted center">Loading…</p>;
  return (
    <div className="page host counter-page">
      {access === "screen" ? (
        <Counter key="screen" lost={() => (setAccess("checking"), setTimeout(check, 1500))} />
      ) : (
        <StaffGate title="Check-in: counter">{(staff) => <Counter staff={staff} />}</StaffGate>
      )}
    </div>
  );
}
