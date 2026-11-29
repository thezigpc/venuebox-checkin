// /admin: the staff page. Today's check-ins, members, kiosks, settings, and what happens to
// patrons' phone numbers.
//
// Numbers are masked everywhere here; staff reveal one member's number on purpose, and it
// hides again by itself. Destructive steps confirm on the page, not with a browser dialog, so
// they behave the same on every screen (a box touch screen in the old devtools touch mode
// answers dialogs "yes" by itself).

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { BoxAdminLink, VenueAnnouncement } from "@bargames/gamekit/client";
import { bgUrl, isOnBox } from "@bargames/sdk/client";
import {
  COUNTRIES,
  LIMITS,
  type AdminState,
  type KioskLayout,
  type KioskList,
  type MediaList,
  type MemberSearch,
  type NewKioskInvite,
  type StaffKiosk,
  type StaffMember,
  type Today,
} from "@checkin/shared";
import { api, ApiError, logoUrl, slideUrl } from "../api";
import { Qr } from "../Qr";
import { StaffGate, type Staff } from "../StaffGate";
import { useVenue } from "../useVenue";

const REVEAL_MS = 20_000;

type Notify = (text: string, error?: boolean) => void;
interface Ctx {
  staff: Staff;
  notify: Notify;
  /** Runs a staff call; a 401 goes back to the sign-in, other errors show as a notice. */
  run: <T>(fn: () => Promise<T>) => Promise<T | undefined>;
}

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const date = (iso: string) =>
  new Date(iso).toLocaleDateString([], {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
const plural = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`;

/** A button that asks "sure?" on the page before it acts. */
function Confirm({
  label,
  question,
  yes,
  onYes,
  danger = true,
}: {
  label: string;
  question: string;
  yes: string;
  onYes: () => void | Promise<void>;
  danger?: boolean;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking)
    return (
      <button
        type="button"
        className={danger ? "danger" : ""}
        onClick={() => setAsking(true)}
      >
        {label}
      </button>
    );
  return (
    <span className="confirm" role="alertdialog" aria-label={question}>
      <span>{question}</span>
      <button
        type="button"
        className={danger ? "danger" : "primary"}
        onClick={() => {
          setAsking(false);
          void onYes();
        }}
      >
        {yes}
      </button>
      <button type="button" onClick={() => setAsking(false)}>
        Cancel
      </button>
    </span>
  );
}

// ------------------------------------------------------------------ today
function TodayCard({ ctx, refreshKey }: { ctx: Ctx; refreshKey: number }) {
  const [today, setToday] = useState<Today | null>(null);
  const { run } = ctx;
  const load = useCallback(async () => {
    const t = await run(api.today);
    if (t) setToday(t);
  }, [run]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 15_000);
    return () => clearInterval(timer);
  }, [load, refreshKey]);

  return (
    <section className="card">
      <div className="card-head">
        <h2>Today's check-ins</h2>
        <span
          className="big-count"
          aria-label={today ? plural(today.count, "check-in") : undefined}
        >
          {today ? today.count : "…"}
        </span>
      </div>
      {today && (
        <p className="muted small">Since {time(today.since)}. Newest first.</p>
      )}
      {today && today.checkIns.length === 0 && (
        <p className="muted">Nobody has checked in yet today.</p>
      )}
      {today && today.checkIns.length > 0 && (
        <ul className="rows">
          {today.checkIns.map((c) => (
            <li key={`${c.memberId}-${c.at}`}>
              <span className="when">{time(c.at)}</span>
              <span className="who">
                {c.firstName || <span className="muted">No name</span>}
              </span>
              <span className="phone">{c.contactMasked}</span>
              <span className={`tag${c.firstVisit ? " is-new" : ""}`}>
                {c.firstVisit ? "First visit" : `Visit ${c.visit}`}
              </span>
            </li>
          ))}
        </ul>
      )}
      {today && today.count > today.checkIns.length && (
        <p className="muted small">
          Showing the latest {today.checkIns.length}.
        </p>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ members
function MemberRow({
  m,
  ctx,
  onGone,
}: {
  m: StaffMember;
  ctx: Ctx;
  onGone: () => void;
}) {
  const [full, setFull] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);

  const reveal = async () => {
    const r = await ctx.run(() => api.reveal(m.id));
    if (!r) return;
    setFull([r.phone, r.email].filter(Boolean).join(" · "));
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setFull(""), REVEAL_MS);
  };
  const clearPin = async () => {
    const r = await ctx.run(() => api.clearPin(m.id));
    if (!r) return;
    ctx.notify(
      `${m.firstName || "The member"}'s PIN is cleared. They can choose a new one at their next check-in.`,
    );
    onGone();
  };
  const remove = async () => {
    const r = await ctx.run(() => api.deleteMember(m.id));
    if (!r) return;
    ctx.notify(
      `Deleted${m.firstName ? ` ${m.firstName}` : ""}: the member and ${plural(r.visitsRemoved, "visit")}.`,
    );
    onGone();
  };

  return (
    <li className="member">
      <div className="member-main">
        <span className="who">
          {m.firstName || <span className="muted">No name</span>}
          {m.nickname && <span className="muted"> “{m.nickname}”</span>}
        </span>
        <span className="phone">{full || m.contactMasked}</span>
        <span className="muted small">
          {plural(m.visitCount, "visit")} · last {date(m.lastSeen)} · first{" "}
          {date(m.firstSeen)}
          {m.points > 0 && ` · ${plural(m.points, "point")}`}
          {m.hasPin && " · has a PIN"}
        </span>
        {m.blocked && <span className="tag is-blocked">Blocked</span>}
      </div>
      <div className="member-actions">
        {full ? (
          <button type="button" onClick={() => setFull("")}>
            Hide
          </button>
        ) : (
          <button type="button" onClick={() => void reveal()}>
            Show contact
          </button>
        )}
        {m.hasPin && (
          <Confirm
            label="Clear PIN"
            question="Clear this member's PIN? Do it only for the member themselves: without it, anyone who knows their number can check in as them."
            yes="Yes, clear it"
            onYes={clearPin}
            danger={false}
          />
        )}
        <Confirm
          label="Delete"
          question="Delete this member and their visits?"
          yes="Yes, delete"
          onYes={remove}
        />
      </div>
    </li>
  );
}

function MembersCard({ ctx, onChanged }: { ctx: Ctx; onChanged: () => void }) {
  const [q, setQ] = useState("");
  const [found, setFound] = useState<MemberSearch | null>(null);
  const { run } = ctx;
  const search = useCallback(
    async (text: string) => {
      const r = await run(() => api.members(text));
      if (r) setFound(r);
    },
    [run],
  );
  useEffect(() => {
    const t = setTimeout(() => void search(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q, search]);

  return (
    <section className="card">
      <h2>Members</h2>
      <form onSubmit={(e) => (e.preventDefault(), void search(q.trim()))}>
        <label>
          Find a member
          <input
            type="text"
            value={q}
            maxLength={40}
            placeholder="Last 4 digits, or a first name"
            onChange={(e) => setQ(e.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
          />
        </label>
      </form>
      {found && (
        <p className="muted small">
          {q.trim()
            ? `${plural(found.total, "match", "matches")}.`
            : `${plural(found.total, "member")}, most recent first.`}
          {found.total > found.members.length &&
            ` Showing ${found.members.length}; search to narrow it down.`}
        </p>
      )}
      {found && found.members.length > 0 && (
        <ul className="rows">
          {found.members.map((m) => (
            <MemberRow
              key={m.id}
              m={m}
              ctx={ctx}
              onGone={() => {
                void search(q.trim());
                onChanged();
              }}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ kiosks
function InviteCard({
  invite,
  onDone,
}: {
  invite: NewKioskInvite;
  onDone: () => void;
}) {
  const url = new URL(bgUrl(invite.path), location.origin).toString();
  const [copied, setCopied] = useState(false);
  const [left, setLeft] = useState(
    () => Date.parse(invite.expiresAt) - Date.now(),
  );
  useEffect(() => {
    const t = setInterval(
      () => setLeft(Date.parse(invite.expiresAt) - Date.now()),
      1000,
    );
    return () => clearInterval(t);
  }, [invite.expiresAt]);
  useEffect(() => {
    if (left <= 0) onDone();
  }, [left, onDone]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* no clipboard here: the link is on the page to copy by hand */
    }
  };
  const mins = Math.max(0, Math.ceil(left / 60_000));
  return (
    <div className="invite">
      <h3>Set up “{invite.name}”</h3>
      <p>
        On the screen that will be the kiosk, do one of these. It works once, on
        one screen, for the next {plural(mins, "minute")}.
      </p>
      <div className="invite-ways">
        <div>
          <strong>Scan or open the link</strong>
          <Qr url={url} className="invite-qr" />
          <input
            type="text"
            readOnly
            value={url}
            onFocus={(e) => e.currentTarget.select()}
            aria-label="Kiosk link"
          />
          <button type="button" onClick={() => void copy()}>
            {copied ? "Copied" : "Copy link"}
          </button>
        </div>
        <div>
          <strong>Or type this code on the screen</strong>
          <p className="invite-code">
            {invite.code.replace(/(\d{4})(\d{4})/, "$1 $2")}
          </p>
          <p className="muted small">
            For a touch screen plugged into the box: on the box's TVs page, show
            Check-in on that screen, tap <em>Enter setup code</em> there, and
            type the code.
          </p>
        </div>
      </div>
      <p className="muted small">
        Anyone with this link or code can make their device a kiosk until it's
        used, so don't share it.
      </p>
      <button type="button" className="primary" onClick={onDone}>
        Done
      </button>
    </div>
  );
}

function KioskRow({
  k,
  ctx,
  onChange,
}: {
  k: StaffKiosk;
  ctx: Ctx;
  onChange: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(k.name);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const r = await ctx.run(() => api.renameKiosk(k.id, name));
    if (!r) return;
    setEditing(false);
    onChange();
  };
  const revoke = async () => {
    const r = await ctx.run(() => api.revokeKiosk(k.id));
    if (!r) return;
    ctx.notify(`“${k.name}” can't check people in any more.`);
    onChange();
  };
  if (editing)
    return (
      <li className="member">
        <form className="rename" onSubmit={save}>
          <input
            type="text"
            value={name}
            maxLength={40}
            onChange={(e) => setName(e.target.value)}
            aria-label="Kiosk name"
            autoFocus
            required
          />
          <button className="primary" disabled={!name.trim()}>
            Save
          </button>
          <button
            type="button"
            onClick={() => {
              setName(k.name);
              setEditing(false);
            }}
          >
            Cancel
          </button>
        </form>
      </li>
    );
  return (
    <li className="member">
      <div className="member-main">
        <span className="who">{k.name}</span>
        <span className="muted small">
          Added {date(k.createdAt)} ·{" "}
          {k.lastCheckInAt
            ? `last check-in ${date(k.lastCheckInAt)}, ${time(k.lastCheckInAt)}`
            : "no check-ins yet"}
        </span>
      </div>
      <div className="member-actions">
        <button type="button" onClick={() => setEditing(true)}>
          Rename
        </button>
        <Confirm
          label="Revoke"
          question="Stop this screen checking people in?"
          yes="Yes, revoke"
          onYes={revoke}
        />
      </div>
    </li>
  );
}

function KiosksCard({ ctx }: { ctx: Ctx }) {
  const [list, setList] = useState<KioskList | null>(null);
  const [name, setName] = useState("");
  const [invite, setInvite] = useState<NewKioskInvite | null>(null);
  const { run } = ctx;
  const load = useCallback(async () => {
    const r = await run(api.kiosks);
    if (r) setList(r);
  }, [run]);
  useEffect(() => {
    void load();
    // A screen that opens its link shows up here by itself.
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [load]);
  // The link was used: the invite is gone from the list, so put its card away.
  useEffect(() => {
    if (invite && list && !list.invites.some((i) => i.id === invite.id)) {
      setInvite(null);
      if (list.kiosks.some((k) => k.name === invite.name))
        ctx.notify(`“${invite.name}” is set up.`);
    }
  }, [invite, list, ctx]);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    const r = await run(() => api.addKiosk(name));
    if (!r) return;
    // The list first, so it already holds this invite: the card closes when it leaves the list.
    const fresh = await run(api.kiosks);
    if (fresh) setList(fresh);
    setInvite(r.invite);
    setName("");
  };
  const closeInvite = useCallback(() => {
    setInvite(null);
    void load();
  }, [load]);

  return (
    <section className="card">
      <h2>Kiosks</h2>
      <p className="muted small">
        Only a kiosk can check people in, unless you turn on “Phones can check
        in” under Settings. A touch screen plugged into the box is one already:
        put Check-in on it in the box admin (Screens), with nothing to set up
        here. Any other screen (an iPad, a PC at the counter) is added below.
        Opening the kiosk page anywhere else does nothing.
      </p>
      {list && list.kiosks.length === 0 && !invite && (
        <p className="muted">No other screens yet.</p>
      )}
      {list && list.kiosks.length > 0 && (
        <ul className="rows">
          {list.kiosks.map((k) => (
            <KioskRow key={k.id} k={k} ctx={ctx} onChange={() => void load()} />
          ))}
        </ul>
      )}
      {list &&
        list.invites
          .filter((i) => i.id !== invite?.id)
          .map((i) => (
            <p key={i.id} className="muted small pending">
              “{i.name}” is waiting to be set up (until {time(i.expiresAt)}).{" "}
              <button
                type="button"
                className="link"
                onClick={() =>
                  void run(() => api.cancelInvite(i.id)).then(
                    (r) => r && setList(r),
                  )
                }
              >
                Cancel it
              </button>
            </p>
          ))}
      {invite ? (
        <InviteCard invite={invite} onDone={closeInvite} />
      ) : (
        <form className="add-kiosk" onSubmit={add}>
          <label>
            Add a kiosk
            <input
              type="text"
              value={name}
              maxLength={40}
              placeholder="Its name, e.g. Front door"
              onChange={(e) => setName(e.target.value)}
              autoComplete="off"
            />
          </label>
          <button className="primary">Add a kiosk</button>
        </form>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ settings + privacy
type NumberKey = keyof typeof LIMITS;
const NUMBER_FIELDS: { key: NumberKey; label: string; hint: string }[] = [
  {
    key: "repeatWindowHours",
    label: "Same number again counts as one visit for (hours)",
    hint: "Checking in twice within this time says “You're already checked in”.",
  },
  {
    key: "retentionDays",
    label: "Keep visits for (days)",
    hint: "Older visits are deleted automatically. Members and their visit counts stay until you delete them.",
  },
];
/** Under the opening-hours switch: a grace period either side of the venue's hours. */
const MARGIN_FIELDS: { key: NumberKey; label: string; hint: string }[] = [
  {
    key: "hoursEarlyMin",
    label: "Phones can start before opening (minutes)",
    hint: "0 means at opening time.",
  },
  {
    key: "hoursLateMin",
    label: "Phones can keep going after closing (minutes)",
    hint: "0 means until closing time.",
  },
];
const ALL_NUMBER_FIELDS = [...NUMBER_FIELDS, ...MARGIN_FIELDS];

function SettingsCard({
  ctx,
  state,
  onSaved,
  onBox,
}: {
  ctx: Ctx;
  state: AdminState;
  onSaved: () => void;
  onBox: boolean;
}) {
  const [name, setName] = useState(state.settings.name);
  const [country, setCountry] = useState(state.settings.country);
  // Number fields are text while typing (kit 0.10.4: type="text" inputMode="numeric"), so a
  // field can be emptied and retyped; the server checks the ranges on save.
  const [numbers, setNumbers] = useState<Record<NumberKey, string>>(
    () =>
      Object.fromEntries(
        ALL_NUMBER_FIELDS.map((f) => [f.key, String(state.settings[f.key])]),
      ) as Record<NumberKey, string>,
  );
  const [phoneCheckIn, setPhoneCheckIn] = useState(state.settings.phoneCheckIn);
  const [hoursOnly, setHoursOnly] = useState(state.settings.hoursOnly);
  const [saving, setSaving] = useState(false);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    const patch = {
      name,
      country,
      phoneCheckIn,
      hoursOnly,
      ...Object.fromEntries(
        ALL_NUMBER_FIELDS.map((f) => [
          f.key,
          numbers[f.key] === "" ? NaN : Number(numbers[f.key]),
        ]),
      ),
    };
    const r = await ctx.run(() => api.saveSettings(patch));
    setSaving(false);
    if (!r) return;
    ctx.notify("Saved. Kiosks pick it up within half a minute.");
    onSaved();
  };
  const numberField = (f: { key: NumberKey; label: string; hint: string }) => (
    <label key={f.key}>
      {f.label}
      <input
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        maxLength={4}
        value={numbers[f.key] ?? ""}
        onChange={(e) =>
          setNumbers({
            ...numbers,
            [f.key]: e.target.value.replace(/[^0-9]/g, ""),
          })
        }
        required
      />
      <span className="muted small">
        {LIMITS[f.key][0]} to {LIMITS[f.key][1]}. {f.hint}
      </span>
    </label>
  );
  const countries = COUNTRIES.some((c) => c.code === country)
    ? COUNTRIES
    : [...COUNTRIES, { code: country, name: country }];

  return (
    <form className="card settings" onSubmit={save}>
      <h2>Settings</h2>
      {!onBox && (
        <label>
          Name
          <input
            type="text"
            value={name}
            maxLength={60}
            placeholder="Check-in"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
      )}
      <label>
        Country
        <select value={country} onChange={(e) => setCountry(e.target.value)}>
          {countries.map((c) => (
            <option key={c.code} value={c.code}>
              {c.name}
            </option>
          ))}
        </select>
        <span className="muted small">
          How numbers typed on the kiosk are read and shown.
          {state.countryFromVenue
            ? " It follows the venue's country in the box admin until you choose another here."
            : ""}
        </span>
      </label>
      {NUMBER_FIELDS.map((f) => numberField(f))}
      <label className="switch">
        <input
          type="checkbox"
          checked={phoneCheckIn}
          onChange={(e) => setPhoneCheckIn(e.target.checked)}
        />
        <span>Phones can check in</span>
        <span className="muted small">
          A patron on the venue's internet opens Check-in on their own phone and
          checks in there, so you don't need a kiosk. A phone on mobile data, or
          anywhere else, can't. Each phone gets only a few check-ins a day.
          {!onBox &&
            " This needs a Bar Games box: on its own, the app can't tell who is at the venue."}
        </span>
      </label>
      <label className="switch">
        <input
          type="checkbox"
          checked={hoursOnly}
          disabled={!phoneCheckIn}
          onChange={(e) => setHoursOnly(e.target.checked)}
        />
        <span>Phones only during opening hours</span>
        <span className="muted small">
          Outside the venue's opening hours a phone can't check in. Kiosks
          always can.{" "}
          {state.venueHours === "set"
            ? "The hours are the venue's business hours in the box admin under Venue, special dates included."
            : state.venueHours === "unset"
              ? "The venue's business hours (or its time zone) aren't set yet: set them in the box admin under Venue. Until then phones can check in at any time."
              : "This needs box 0.35.0 or newer, which keeps the venue's business hours. Until then phones can check in at any time."}
        </span>
      </label>
      {phoneCheckIn && hoursOnly && (
        <div className="margins">
          {MARGIN_FIELDS.map((f) => numberField(f))}
        </div>
      )}
      <button className="primary" disabled={saving}>
        {saving ? "Saving…" : "Save"}
      </button>
    </form>
  );
}

// ------------------------------------------------------------------ kiosk look
const LAYOUT_CHOICES: { value: KioskLayout; label: string; hint: string }[] = [
  { value: "keypad", label: "Keypad only", hint: "The number pad fills the screen." },
  { value: "slides-left", label: "Slides on the left", hint: "Your slides turn on the left, the keypad is on the right." },
  { value: "slides-right", label: "Slides on the right", hint: "The keypad is on the left, your slides on the right." },
];

function LookCard({ ctx, state, onSaved, venueLogo }: { ctx: Ctx; state: AdminState; onSaved: () => void; venueLogo?: string }) {
  const s = state.settings;
  const [layout, setLayout] = useState<KioskLayout>(s.layout);
  const [seconds, setSeconds] = useState(String(s.slideSeconds));
  const [showLogo, setShowLogo] = useState(s.showLogo);
  const [showName, setShowName] = useState(s.showName);
  const [saving, setSaving] = useState(false);
  const [media, setMedia] = useState<MediaList | null>(null);
  const [uploading, setUploading] = useState("");
  const { run, notify } = ctx;

  useEffect(() => {
    void run(api.media).then((m) => m && setMedia(m));
  }, [run]);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    const r = await run(() => api.saveSettings({ layout, slideSeconds: seconds === "" ? NaN : Number(seconds), showLogo, showName }));
    setSaving(false);
    if (!r) return;
    notify("Saved. Kiosks pick it up within half a minute.");
    onSaved();
  };

  const addSlides = async (files: FileList | null) => {
    if (!files?.length || !media) return;
    const list = [...files];
    let added = 0;
    for (const [i, f] of list.entries()) {
      setUploading(list.length > 1 ? `Adding slide ${i + 1} of ${list.length}…` : "Adding the slide…");
      const m = await run(() => api.uploadSlide(f));
      if (!m) break;
      setMedia(m);
      added++;
    }
    setUploading("");
    if (added) notify(`${plural(added, "slide")} added. Kiosks show ${added === 1 ? "it" : "them"} within half a minute.`);
  };
  const setLogo = async (files: FileList | null) => {
    const f = files?.[0];
    if (!f) return;
    setUploading("Uploading the logo…");
    const m = await run(() => api.uploadLogo(f));
    setUploading("");
    if (m) {
      setMedia(m);
      notify("Logo saved. Kiosks show it within half a minute.");
    }
  };
  const move = async (from: number, to: number) => {
    if (!media || to < 0 || to >= media.slides.length) return;
    const ids = media.slides.map((x) => x.id);
    ids.splice(to, 0, ...ids.splice(from, 1));
    const m = await run(() => api.orderSlides(ids));
    if (m) setMedia(m);
  };
  const remove = async (id: string) => {
    const m = await run(() => api.deleteSlide(id));
    if (m) setMedia(m);
  };
  const removeLogo = async () => {
    const m = await run(api.deleteLogo);
    if (m) setMedia(m);
  };

  const logoShown = media?.logo ? logoUrl(media.logo.id) : venueLogo;
  const full = !!media && media.slides.length >= media.maxSlides;
  return (
    <form className="card settings look" onSubmit={save}>
      <h2>Kiosk look</h2>
      <fieldset className="layouts">
        <legend>Layout</legend>
        {LAYOUT_CHOICES.map((c) => (
          <label key={c.value} className={`layout-choice${layout === c.value ? " is-on" : ""}`}>
            <input type="radio" name="layout" value={c.value} checked={layout === c.value} onChange={() => setLayout(c.value)} />
            <span className={`layout-pic layout-${c.value}`} aria-hidden="true">
              <i />
              <b />
            </span>
            <span className="layout-label">{c.label}</span>
            <span className="muted small">{c.hint}</span>
          </label>
        ))}
      </fieldset>
      {layout !== "keypad" && (
        <p className="muted small">
          Slides show on screens wider than they are tall. An iPad held upright, or a patron's phone, gets the keypad alone. With no slides, that side shows your logo large.
        </p>
      )}
      <label>
        Seconds per slide
        <input type="text" inputMode="numeric" pattern="[0-9]*" maxLength={3} value={seconds} onChange={(e) => setSeconds(e.target.value.replace(/[^0-9]/g, ""))} required />
        <span className="muted small">
          {LIMITS.slideSeconds[0]} to {LIMITS.slideSeconds[1]}.
        </span>
      </label>
      <label className="switch">
        <input type="checkbox" checked={showLogo} onChange={(e) => setShowLogo(e.target.checked)} />
        <span>Show the logo</span>
        <span className="muted small">The logo you upload below, or else the venue's logo from the box admin (Branding).</span>
      </label>
      <label className="switch">
        <input type="checkbox" checked={showName} onChange={(e) => setShowName(e.target.checked)} />
        <span>Show the venue's name</span>
        <span className="muted small">Turn it off when the logo already says it.</span>
      </label>
      <button className="primary" disabled={saving}>
        {saving ? "Saving…" : "Save"}
      </button>

      <h3>Logo</h3>
      <div className="logo-row">
        <div className="logo-box">{logoShown ? <img src={logoShown} alt="The kiosk's logo" /> : <span className="muted small">No logo</span>}</div>
        <div className="logo-actions">
          <label className={`button file-button${uploading ? " is-disabled" : ""}`}>
            {media?.logo ? "Replace logo" : "Upload a logo"}
            <input type="file" accept="image/png,image/jpeg,image/webp" disabled={!!uploading || !media} onChange={(e) => void setLogo(e.target.files).finally(() => (e.target.value = ""))} />
          </label>
          {media?.logo && <Confirm label="Remove" question={venueLogo ? "Use the venue's logo again?" : "Remove the logo?"} yes="Remove" onYes={removeLogo} />}
          <span className="muted small">
            {media?.logo
              ? "Uploaded here, for the kiosk only."
              : venueLogo
                ? "This is the venue's logo from the box admin. Upload one to show another on the kiosk."
                : "A PNG with a see-through background looks best."}
          </span>
        </div>
      </div>

      <h3>
        Slides {media && <span className="muted small">({media.slides.length} of {media.maxSlides})</span>}
      </h3>
      {media && media.slides.length === 0 && <p className="muted small">No slides yet. Add your posters: the week's events, specials, a menu.</p>}
      {media && media.slides.length > 0 && (
        <ol className="slide-list">
          {media.slides.map((sl, i) => (
            <li key={sl.id}>
              <img src={slideUrl(sl.id)} alt={`Slide ${i + 1}`} loading="lazy" />
              <div className="slide-actions">
                <button type="button" disabled={i === 0} onClick={() => void move(i, i - 1)} aria-label={`Move slide ${i + 1} earlier`}>
                  ←
                </button>
                <button type="button" disabled={i === media.slides.length - 1} onClick={() => void move(i, i + 1)} aria-label={`Move slide ${i + 1} later`}>
                  →
                </button>
                <Confirm label="Delete" question="Delete it?" yes="Delete" onYes={() => remove(sl.id)} />
              </div>
            </li>
          ))}
        </ol>
      )}
      <div className="slide-add">
        <label className={`button file-button${full || uploading ? " is-disabled" : ""}`}>
          Add slides
          <input type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={full || !!uploading || !media} onChange={(e) => void addSlides(e.target.files).finally(() => (e.target.value = ""))} />
        </label>
        <span className="muted small" role="status">
          {uploading ||
            (full
              ? "That's the most slides a kiosk can have. Delete one to add another."
              : `JPG, PNG or WebP, up to ${media?.maxUploadMb ?? 15} MB each. On a widescreen kiosk the slide side is about square; a picture of any other shape is shown whole, over a blurred copy of itself.`)}
        </span>
      </div>
    </form>
  );
}

function PrivacyCard({ ctx, state }: { ctx: Ctx; state: AdminState }) {
  const where = state.onBox ? "this box" : "this server";
  const onBoxMembers = state.members === "box";
  const exportCsv = async () => {
    const r = await ctx.run(api.exportMembers);
    if (!r) return;
    const url = URL.createObjectURL(r.blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = r.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    ctx.notify(
      "Exported. The file holds every member's full number and email: keep it somewhere safe.",
    );
  };
  return (
    <section className="card privacy">
      <h2>Patrons' phone numbers</h2>
      {state.membersProblem && <p className="warn">{state.membersProblem}</p>}
      {!state.membersProblem && state.onBox && !onBoxMembers && (
        <p className="warn">
          Members are kept by Check-in alone for now. To share them with the
          box's other apps, and to get PINs and phone links, allow Check-in
          under <strong>Settings → Members</strong> in the box admin (box 0.33.0
          or newer). The members here move over by themselves.
        </p>
      )}
      <ul>
        {onBoxMembers && (
          <li>
            <strong>Members are kept by the box</strong>, so its other apps can
            greet a member by the name they chose. Those apps never get a number
            or an email. The box admin (Settings → Members) is where staff add
            notes, tags and points, or block someone.
          </li>
        )}
        <li>
          <strong>Numbers stay on {where} only.</strong> They're never sent
          anywhere else
          {state.onBox
            ? " (on the box, check-in has no internet access at all)"
            : ""}
          , and never to other apps or to Home Assistant, which only hear
          “someone checked in”.
        </li>
        <li>
          Numbers are hidden except for the last four digits. “Show contact”
          shows one member's number (and email, if the box has one) for 20
          seconds, and the server notes that it was shown.
        </li>
        {onBoxMembers && (
          <li>
            A member can choose a PIN at the kiosk so nobody else checks in with
            their number. “Clear PIN” is for a member who forgot theirs.
          </li>
        )}
        <li>
          “Delete” removes a member and all their visits, for anyone who asks.
        </li>
        <li>
          Visits are deleted after {plural(state.settings.retentionDays, "day")}
          . Nobody is texted: check-in doesn't send messages.
        </li>
      </ul>
      <p className="muted small">
        Now: {plural(state.counts.members, "member")},{" "}
        {plural(state.counts.visits, "visit")} kept,{" "}
        {plural(state.counts.kiosks, "kiosk")}.
      </p>
      <div className="export">
        <Confirm
          label="Export members (CSV)"
          question="The file will hold every member's full phone number and email. Export it?"
          yes="Yes, export"
          onYes={exportCsv}
          danger={false}
        />
        <span className="muted small">
          For the owner: phone, email, names, first and last visit, visit count,
          points.
        </span>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ page
function StaffPage({ staff }: { staff: Staff }) {
  const venue = useVenue();
  const [state, setState] = useState<AdminState | null>(null);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(
    null,
  );
  const [changed, setChanged] = useState(0);

  const notify = useCallback<Notify>(
    (text, error = false) => setNotice({ text, error }),
    [],
  );
  const run = useCallback(
    async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await fn();
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) staff.expired();
        else
          notify(
            err instanceof Error ? err.message : "That didn't work.",
            true,
          );
        return undefined;
      }
    },
    [staff, notify],
  );
  const ctxRef = useRef<Ctx>({ staff, notify, run });
  ctxRef.current = { staff, notify, run };
  const [ctx] = useState<Ctx>(() => ({
    staff,
    notify: (t, e) => ctxRef.current.notify(t, e),
    run: (fn) => ctxRef.current.run(fn),
  }));

  const load = useCallback(async () => {
    const s = await run(api.state);
    if (s) setState(s);
  }, [run]);
  useEffect(() => {
    document.title = "Check-in: staff";
    void load();
  }, [load, changed]);
  useEffect(() => {
    if (!notice || notice.error) return;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  return (
    <>
      <header className="host-header">
        <h1>Check-in</h1>
        <nav>
          <a href={bgUrl("/counter")}>Counter screen</a>
          <a href={bgUrl("/kiosk")} target="_blank" rel="noreferrer">
            Kiosk page
          </a>
          <button className="link" onClick={() => void staff.signOut()}>
            Sign out
          </button>
        </nav>
      </header>
      {notice && (
        <div
          className={`notice-bar${notice.error ? " is-error" : ""}`}
          role="status"
        >
          <span>{notice.text}</span>
          <button
            className="link"
            onClick={() => setNotice(null)}
            aria-label="Dismiss"
          >
            ×
          </button>
        </div>
      )}
      <div className="grid">
        <TodayCard ctx={ctx} refreshKey={changed} />
        <MembersCard ctx={ctx} onChanged={() => setChanged((n) => n + 1)} />
        <KiosksCard ctx={ctx} />
        {state && (
          <SettingsCard
            key={JSON.stringify(state.settings)}
            ctx={ctx}
            state={state}
            onSaved={() => setChanged((n) => n + 1)}
            onBox={isOnBox(venue)}
          />
        )}
        {state && (
          <LookCard
            key={`look-${state.settings.layout}-${state.settings.slideSeconds}-${state.settings.showLogo}-${state.settings.showName}`}
            ctx={ctx}
            state={state}
            onSaved={() => setChanged((n) => n + 1)}
            venueLogo={isOnBox(venue) ? venue.game.theme.logoUrl : undefined}
          />
        )}
        {state && <PrivacyCard ctx={ctx} state={state} />}
      </div>
    </>
  );
}

export function AdminPage(): ReactNode {
  const venue = useVenue();
  return (
    <div className="page host">
      <VenueAnnouncement ctx={venue} />
      {isOnBox(venue) && (
        <div className="box-admin">
          <BoxAdminLink ctx={venue} />
        </div>
      )}
      <StaffGate title="Check-in: staff">
        {(staff) => <StaffPage staff={staff} />}
      </StaffGate>
    </div>
  );
}
