// The HTTP app. Built by a function so tests can run it in-process with their own data dir.
//
// Kiosk:  /api/kiosk/*  a screen learns whether it's a kiosk, becomes one (one-time link or
//         code), and checks people in. Everything but "me" and "claim" needs a kiosk, or (when
//         staff turned phone check-in on) a phone at the venue.
// Staff:  /api/admin/*  behind the kit's admin sign-in (box staff sign-in, the box's password,
//         or the app's own password standalone): today, members, kiosks, settings, the kiosk's
//         look (slides, logo), export.
//         The counter screen (/counter) is the staff's live view: /api/admin/live (long polling)
//         and one member's record to change.
// Media:  /api/media/*  the kiosk's slides and logo, for any screen (posters, nothing personal).
//
// Phone numbers and emails are personal data. They are never logged and never sent in an
// event, and the only response that carries a full one is the staff's "reveal" (and the
// owner's export).

import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import express, { type Request, type Response } from "express";
import { maskEmail } from "@bargames/sdk";
import type { BarGames } from "@bargames/sdk/server";
import { adminRouter, bearerToken, createAdminAuth, createJsonStore, log, serveSpa, type AdminAuth } from "@bargames/gamekit/server";
import path from "node:path";
import {
  cleanMemberEdit,
  cleanPointsChange,
  dayStart,
  DEFAULT_NAME,
  formatNational,
  isCountry,
  isPin,
  maskPhone,
  mergeSettings,
  settingsFromStored,
  type AdminState,
  type CheckInResponse,
  type KioskList,
  type KioskLook,
  type KioskState,
  type MediaList,
  type MemberSearch,
  type NewKioskInvite,
  type PublicConfig,
  type RevealedContact,
  type Settings,
  type StaffKiosk,
  type StaffMember,
  type StaffMemberDetail,
  type Today,
} from "@checkin/shared";
import { CHECKED_IN_EVENT, venueCountry, venueName, venueOpen, venueTimeZone } from "./bargames.js";
import { CheckInService, type CheckInRefusal } from "./checkin.js";
import type { CheckInHooks } from "./hooks.js";
import { KIOSK_COOKIE, KIOSK_COOKIE_MAX_AGE_S, KioskRegistry, readCookie, type Kiosk, type KioskInvite } from "./kiosks.js";
import { LiveFeed } from "./live.js";
import { MAX_SLIDES, MAX_UPLOAD_MB, MediaStore, UploadError } from "./media.js";
import { BOX_ONLY_MESSAGE, JsonMemberStore, MemberError, VenueMemberStore, type Member, type MemberStore } from "./members.js";
import { WindowLimiter } from "./rateLimit.js";
import { VisitLog } from "./visits.js";

export interface AppOptions {
  dataDir: string;
  bg: BarGames;
  adminPassword?: string;
  /** GAME_NAME env (standalone default name). */
  gameName?: string;
  clientDist?: string;
  /** Path prefix the page runs under (SDK 0.10.0), e.g. "/checkin". Default: bg.basePath. */
  basePath?: string;
  /** Clock, for tests. */
  now?: () => number;
  /** How often old visits are swept out (default hourly). */
  sweepMs?: number;
  /** SEAM (for later): rewards, SMS. Empty for now. */
  hooks?: readonly CheckInHooks[];
  /** How long the counter screen's "anything new?" waits (default 20 s). */
  liveWaitMs?: number;
}

export interface CheckInApp {
  app: express.Express;
  members: VenueMemberStore;
  visits: VisitLog;
  kiosks: KioskRegistry;
  auth: AdminAuth;
  limiter: WindowLimiter;
  getSettings(): Settings;
  /** Deletes visits older than the retention setting; returns how many. */
  sweep(): Promise<number>;
  close(): void;
}

const SETTINGS_FILE = "settings.json";
const DAY = 24 * 60 * 60_000;
const MINUTE = 60_000;
/** Check-ins one kiosk may make in a minute (a person typing can't reach it). */
export const CHECKINS_PER_MINUTE = 30;
/** Wrong setup codes or links: per address, and for everyone together, in ten minutes. */
export const CLAIM_FAILS_PER_IP = 8;
export const CLAIM_FAILS_TOTAL = 40;
const CLAIM_WINDOW = 10 * MINUTE;
/** A phone checking in from its own page: tries in ten minutes, and people in twelve hours. */
export const PHONE_TRIES = 12;
const PHONE_TRIES_WINDOW = 10 * MINUTE;
export const PHONE_CHECKINS = 5;
const PHONE_CHECKINS_WINDOW = 12 * 60 * MINUTE;
const MEMBER_LIST_LIMIT = 50;
const MEMBER_ID = /^[a-f0-9]{16}$/;
/** The view id in bargames.json "views": the counter screen on a box screen. */
export const COUNTER_VIEW = "counter";

/** Async route errors go to Express instead of becoming unhandled rejections. */
const safe =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: (err?: unknown) => void) =>
    void fn(req, res).catch(next);

/** A spreadsheet must never run a cell: a value starting like a formula gets a leading '. */
function csvCell(value: string | number): string {
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function membersCsv(members: readonly Member[]): string {
  const rows = [["phone", "email", "first_name", "nickname", "first_seen", "last_seen", "visits", "points", "sms_consent", "email_consent"].join(",")];
  for (const m of members) {
    // The phone is E.164 ("+1828…"): digits after a +, so it can't be a formula; keep it as is.
    rows.push(
      [m.phone ?? "", csvCell(m.email ?? ""), csvCell(m.firstName), csvCell(m.nickname ?? ""), m.firstSeen, m.lastSeen, m.visitCount, m.points, m.consent.sms.status, m.consent.email.status].join(","),
    );
  }
  return rows.join("\r\n") + "\r\n";
}

export async function createApp(o: AppOptions): Promise<CheckInApp> {
  const bg = o.bg;
  const now = o.now ?? Date.now;
  const json = createJsonStore(o.dataDir);

  const storedSettings = await json.read(SETTINGS_FILE);
  let settings = settingsFromStored(storedSettings);
  // The country follows the venue's (SDK 0.20.0) until staff choose another one here.
  let countryChosen = !!storedSettings && typeof storedSettings === "object" && "country" in storedSettings;
  let countryOfVenue: string | undefined;
  const refreshCountry = async () => {
    const c = await venueCountry(bg);
    countryOfVenue = c && isCountry(c) ? c : undefined;
  };
  await refreshCountry();
  const followsVenue = () => !countryChosen && countryOfVenue !== undefined;
  const effective = (): Settings => (followsVenue() ? { ...settings, country: countryOfVenue! } : settings);

  const visits = new VisitLog(o.dataDir);
  await visits.init();
  // All member storage is behind MemberStore (members.ts): this is the one place it's chosen.
  const localMembers = new JsonMemberStore(json);
  await localMembers.init();
  const memberStore = new VenueMemberStore({ local: localMembers, api: bg.members, connected: bg.connected, json, onMoved: (ids) => visits.remap(ids) });
  await memberStore.init();
  const members: MemberStore = memberStore;
  const kiosks = new KioskRegistry(json, now);
  await kiosks.init();
  const limiter = new WindowLimiter(now);
  const media = new MediaStore(o.dataDir, json, now);
  await media.init();
  const feed = new LiveFeed(now);

  const service = new CheckInService({
    members,
    visits,
    settings: effective,
    now,
    hooks: o.hooks ?? [],
    // No phone, no name: only what a counter needs.
    onVisit: ({ visit, firstVisit }) => bg.emit({ type: CHECKED_IN_EVENT, data: { visit, firstVisit } }),
  });

  const auth = createAdminAuth({
    store: json,
    envPassword: o.adminPassword ?? "",
    saltFormat: "bytes",
    // Standalone behind Cloudflare a whole venue shares one public IP, so a per-IP lockout
    // would let any guest lock the staff out; on a box each device has its own address.
    failsAllowed: bg.connected ? undefined : Number.POSITIVE_INFINITY,
    venuePassword: (pw, ip) => bg.checkVenuePassword(pw, ip),
    onBox: bg.connected,
  });
  await auth.init();

  async function sweep(): Promise<number> {
    const gone = await visits.prune(now() - settings.retentionDays * DAY);
    if (gone) log.info("visits", "removed old visits", { removed: gone, retentionDays: settings.retentionDays });
    return gone;
  }
  await sweep();
  const sweeper = setInterval(() => {
    limiter.prune(PHONE_CHECKINS_WINDOW);
    service.prune();
    void refreshCountry();
    void sweep().catch((err: unknown) => log.error("visits", "sweep failed", { err: String(err) }));
  }, o.sweepMs ?? 60 * MINUTE);
  sweeper.unref();

  // The client build being served: a kiosk left on for weeks reloads when it changes.
  const indexHtml = o.clientDist ? path.join(o.clientDist, "index.html") : "";
  const hasClient = !!indexHtml && existsSync(indexHtml);
  const build = hasClient ? createHash("sha1").update(readFileSync(indexHtml)).digest("hex").slice(0, 12) : "dev";

  const displayName = async () => (await venueName(bg)) ?? (settings.name || o.gameName || DEFAULT_NAME);
  const basePath = o.basePath ?? bg.basePath;

  // ----------------------------------------------------------------- kiosk identity
  interface KioskRef {
    id: string;
    name: string;
    /** One of the box's own screens, as opposed to a screen staff set up with a link or code. */
    boxScreen: boolean;
    /** Not a kiosk at all: a patron's own phone at the venue (see phoneState). */
    phone: boolean;
  }

  /** The kiosk a screen became with a setup link or code (our signed cookie). */
  const cookieKiosk = (req: Request): Kiosk | undefined => kiosks.verify(readCookie(req.headers.cookie, KIOSK_COOKIE));

  /**
   * The kiosk behind a request, or undefined. THE one place that decides "is this a kiosk".
   * Two ways to be one:
   *  - a screen plugged into the box (bg.screen, SDK 0.20.0): the box's own browser carries a
   *    cookie only the gateway can read, so there is nothing to set up;
   *  - any other screen (an iPad, a screen on an older box) that staff added with a one-time
   *    link or code: our signed cookie.
   * A box screen staff gave one of our other views (the counter, SDK 0.27.0) is NOT a kiosk,
   * even on a page it navigated to: the view is the screen's assignment, not its address.
   */
  function isKiosk(req: Request): KioskRef | undefined {
    const screen = bg.screen(req);
    if (screen?.view) return undefined;
    if (screen) return { id: `screen:${screen.id}`, name: screen.name || "Box screen", boxScreen: true, phone: false };
    const k = cookieKiosk(req);
    return k && { id: k.id, name: k.name, boxScreen: false, phone: false };
  }

  // Phones are told apart by their address on the venue's network. The address itself isn't
  // kept or logged: only this run's salted hash of it.
  const phoneSalt = randomBytes(16);
  const phoneId = (req: Request) => `phone:${createHash("sha256").update(phoneSalt).update(bg.clientIp(req)).digest("hex").slice(0, 12)}`;

  /**
   * Whether a device that isn't a kiosk may check people in. THE one place that decides it.
   * All of these must hold:
   *  - staff turned "phones can check in" on (off by default);
   *  - the box says the device is at the venue: on its own network ("local") or its Wi-Fi
   *    through the tunnel ("venue-ip"), by bg.onSiteVia (SDK 0.24.0). A whitelisted address
   *    doesn't count (staff whitelist homes and sister venues), nor anyone let in from
   *    elsewhere by open mode or a staff sign-in. Never true off a box;
   *  - with "only during opening hours" on, the venue is open by the box's hours, widened by
   *    staff's minutes early and late (bg's margin, SDK 0.24.0). Hours the box
   *    doesn't know (not set, or an older box) don't close anything.
   */
  function atVenue(req: Request): boolean {
    if (bg.onSite(req) !== true) return false;
    const via = bg.onSiteVia(req);
    // A box before 0.35.0 doesn't say how; its word that the device is there is taken.
    return via === undefined || via === "local" || via === "venue-ip";
  }

  async function phoneState(req: Request): Promise<KioskState["phone"]> {
    if (!settings.phoneCheckIn) return { allowed: false, reason: "off" };
    if (!atVenue(req)) return { allowed: false, reason: "off-site" };
    if (settings.hoursOnly && (await venueOpen(bg, now(), { before: settings.hoursEarlyMin, after: settings.hoursLateMin })).open === false) {
      return { allowed: false, reason: "closed" };
    }
    return { allowed: true };
  }

  /** Who may check someone in from this request: a kiosk, or an allowed phone. */
  async function station(req: Request): Promise<KioskRef | KioskState["phone"] & { allowed: false }> {
    const k = isKiosk(req);
    if (k) return k;
    const p = await phoneState(req);
    return p.allowed ? { id: phoneId(req), name: "Phone", boxScreen: false, phone: true } : p;
  }

  /** The cookie's Path: the prefix the browser sees (the gateway strips it before us). */
  function cookiePath(req: Request): string {
    const forwarded = bg.connected ? req.get("x-forwarded-prefix") : undefined;
    const prefix = forwarded && /^\/[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*$/.test(forwarded) ? forwarded : basePath;
    return `${prefix || ""}/`;
  }

  function kioskCookie(req: Request, value: string, maxAge: number): string {
    const secure = req.get("x-forwarded-proto") === "https" || req.secure;
    return `${KIOSK_COOKIE}=${value}; Path=${cookiePath(req)}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
  }

  /** What staff lists show in place of a number or an email. */
  const contactMasked = (m: Member): string => (m.phone ? maskPhone(m.phone) : m.email ? maskEmail(m.email) : "");
  const staffMember = (m: Member): StaffMember => ({
    id: m.id,
    firstName: m.firstName,
    ...(m.nickname ? { nickname: m.nickname } : {}),
    contactMasked: contactMasked(m),
    firstSeen: m.firstSeen,
    lastSeen: m.lastSeen,
    visitCount: m.visitCount,
    smsConsent: m.consent.sms.status,
    points: m.points,
    hasPin: m.hasPin,
    blocked: m.blocked,
  });
  const staffKiosk = (k: Kiosk): StaffKiosk => ({ id: k.id, name: k.name, createdAt: k.createdAt, lastCheckInAt: k.lastCheckInAt });
  const staffInvite = (i: KioskInvite) => ({ id: i.id, name: i.name, expiresAt: new Date(i.expiresAt).toISOString() });

  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", false);

  // Bar Games: /__bargames/* (venue.json, theme.css, status). Before the SPA catch-all.
  app.use(bg.middleware());

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.get(
    "/api/config",
    safe(async (_req, res) => {
      const body: PublicConfig = { gameName: await displayName() };
      res.set("Cache-Control", "no-cache");
      res.json(body);
    }),
  );

  // ----------------------------------------------------------------- media
  const look = (): KioskLook => {
    const m = media.list();
    return { layout: settings.layout, slideSeconds: settings.slideSeconds, slides: m.slides.map((s) => s.id), logo: m.logo?.id ?? null, showLogo: settings.showLogo, showName: settings.showName };
  };
  // An id is new for every upload, so a screen may keep an image for good.
  for (const kind of ["slide", "logo"] as const) {
    const ext = kind === "slide" ? "jpg" : "png";
    app.get(`/api/media/${kind === "slide" ? "slides" : "logo"}/:file`, (req, res) => {
      const m = new RegExp(`^([a-f0-9]{16})\.${ext}$`).exec(String(req.params.file));
      const file = m ? media.file(kind, m[1]) : undefined;
      if (!file) return void res.status(404).json({ ok: false, error: "Not found." });
      res.set({ "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" });
      res.type(ext).sendFile(file, (err) => {
        if (err && !res.headersSent) res.status(404).json({ ok: false, error: "Not found." });
      });
    });
  }

  // ----------------------------------------------------------------- kiosk
  const kiosk = express.Router();
  kiosk.use(express.json({ limit: "2kb" }));
  kiosk.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  // Any screen may ask what it is. A kiosk gets its name; everyone else gets "not a kiosk".
  kiosk.get(
    "/me",
    safe(async (req, res) => {
      const k = isKiosk(req);
      const own = cookieKiosk(req);
      const had = readCookie(req.headers.cookie, KIOSK_COOKIE) !== undefined;
      // Renewed on each page load; a revoked or forged cookie is cleared.
      if (own && req.query.renew === "1") res.append("Set-Cookie", kioskCookie(req, kiosks.cookieFor(own), KIOSK_COOKIE_MAX_AGE_S));
      else if (!own && had) res.append("Set-Cookie", kioskCookie(req, "", 0));
      await refreshCountry();
      const body: KioskState = { kiosk: k ? { name: k.name, boxScreen: k.boxScreen } : null, phone: await phoneState(req), gameName: await displayName(), country: effective().country, build, look: look() };
      res.json(body);
    }),
  );

  // A one-time link token, or the code typed on the screen, becomes the kiosk cookie.
  kiosk.post(
    "/claim",
    safe(async (req, res) => {
      const ip = bg.clientIp(req);
      if (limiter.count(`claim:${ip}`, CLAIM_WINDOW) >= CLAIM_FAILS_PER_IP || limiter.count("claim:*", CLAIM_WINDOW) >= CLAIM_FAILS_TOTAL) {
        return void res.status(429).json({ ok: false, error: "Too many wrong tries. Wait ten minutes, or ask staff for a new kiosk link." });
      }
      const k = await kiosks.claim({ token: req.body?.token, code: req.body?.code });
      if (!k) {
        limiter.record(`claim:${ip}`);
        limiter.record("claim:*");
        return void res.status(404).json({ ok: false, error: "That kiosk link or code isn't valid any more. Ask staff to add the kiosk again." });
      }
      log.info("kiosks", "kiosk set up", { kioskId: k.id, name: k.name });
      res.append("Set-Cookie", kioskCookie(req, kiosks.cookieFor(k), KIOSK_COOKIE_MAX_AGE_S));
      res.json({ ok: true, kiosk: { name: k.name, boxScreen: false } });
    }),
  );

  const NOT_KIOSK: CheckInResponse = { ok: false, code: "not-kiosk", error: "This screen isn't set up as a check-in kiosk." };
  const CLOSED: CheckInResponse = { ok: false, code: "closed", error: "Check-in is open during our opening hours." };
  const refused = (s: { reason: string }) => (s.reason === "closed" ? CLOSED : NOT_KIOSK);
  const SLOW_PHONE: CheckInResponse = { ok: false, code: "slow-down", error: "That's enough check-ins from this phone for now. Please see a member of staff." };
  const REFUSALS: Record<CheckInRefusal, [status: number, error: string]> = {
    invalid: [400, "That doesn't look like a phone number. Check it and try again."],
    "pin-needed": [401, "Enter your PIN."],
    "pin-wrong": [403, "That PIN isn't right. Try again."],
    "pin-locked": [429, "Too many wrong PINs. Wait 15 minutes, or ask a member of staff."],
    // Not a word about why: that's between them and the staff.
    blocked: [403, "Please see a member of staff."],
  };

  kiosk.post(
    "/checkin",
    safe(async (req, res) => {
      const k = await station(req);
      if ("allowed" in k) return void res.status(403).json(refused(k));
      if (k.phone) {
        // Anyone in the room has a phone: a typed number tells a name, so a phone gets few goes.
        if (limiter.count(`phone-ok:${k.id}`, PHONE_CHECKINS_WINDOW) >= PHONE_CHECKINS || !limiter.take(`phone:${k.id}`, PHONE_TRIES, PHONE_TRIES_WINDOW)) {
          return void res.status(429).json(SLOW_PHONE);
        }
      } else if (!limiter.take(`checkin:${k.id}`, CHECKINS_PER_MINUTE, MINUTE)) {
        const body: CheckInResponse = { ok: false, code: "slow-down", error: "One moment, then try again." };
        return void res.status(429).json(body);
      }
      const typed = typeof req.body?.number === "string" ? req.body.number : "";
      const pin = isPin(req.body?.pin) ? req.body.pin : undefined;
      let r;
      try {
        r = await service.checkIn(typed, k.id, pin);
      } catch (err) {
        // The box's members can't be reached, or the venue turned the app's access off.
        log.error("checkin", "check-in failed", { err: String(err), kioskId: k.id });
        const body: CheckInResponse = { ok: false, code: "unavailable", error: "Check-in isn't working right now. Please tell a member of staff." };
        return void res.status(503).json(body);
      }
      if (!r.ok) {
        const [status, error] = REFUSALS[r.reason];
        if (r.reason === "pin-wrong" || r.reason === "pin-locked") log.info("checkin", "PIN refused", { reason: r.reason, kioskId: k.id });
        const body: CheckInResponse = { ok: false, code: r.reason, error };
        return void res.status(status).json(body);
      }
      if (k.phone) limiter.record(`phone-ok:${k.id}`);
      feed.push({ kind: "checkin", memberId: r.member.id, result: r.result, visit: r.visit, firstVisit: r.firstVisit, station: k.phone ? "Phone" : k.name });
      if (r.result === "welcome") {
        if (!k.boxScreen && !k.phone) void kiosks.used(k.id).catch(() => undefined);
        log.info("checkin", "checked in", { memberId: r.member.id, visit: r.visit, firstVisit: r.firstVisit, kioskId: k.id });
      }
      const onBox = (await members.where().catch(() => "local")) === "box";
      // Only this patron's own first name and visit count go back to the screen.
      const body: CheckInResponse = {
        ok: true,
        result: r.result,
        firstVisit: r.firstVisit,
        visit: r.visit,
        firstName: r.member.firstName,
        token: r.token,
        askName: r.askName,
        canSetPin: onBox && !r.member.hasPin,
        canLinkPhone: onBox,
      };
      res.json(body);
    }),
  );

  /** What a kiosk does with the check-in it just made: each needs that check-in's token. */
  const extra = (path: string, run: (k: KioskRef, body: Record<string, unknown>) => Promise<{ ok: true } | { ok: false; error: string; status: number }>) =>
    kiosk.post(
      path,
      safe(async (req, res) => {
        const k = await station(req);
        if ("allowed" in k) return void res.status(403).json(refused(k));
        const r = await run(k, (req.body ?? {}) as Record<string, unknown>);
        if (!r.ok) return void res.status(r.status).json({ ok: false, error: r.error });
        res.json(r);
      }),
    );

  // The counter screen hears whose record changed; the kiosk isn't told the member's id.
  extra("/name", async (k, body) => {
    const r = await service.setFirstName(body.token, k.id, body.firstName);
    if (!r.ok) return r;
    feed.push({ kind: "updated", memberId: r.memberId });
    return { ok: true, firstName: r.firstName };
  });
  extra("/pin", async (k, body) => {
    const r = await service.setPin(body.token, k.id, body.pin);
    if (!r.ok) return r;
    log.info("checkin", "PIN set", { kioskId: k.id });
    feed.push({ kind: "updated", memberId: r.memberId });
    return { ok: true };
  });
  // A kiosk shows the link as a QR; a phone opens it itself and comes back to the app's page.
  extra("/link", (k, body) => service.phoneLink(body.token, k.id, k.phone ? "/?linked=1" : undefined));
  extra("/done", async (k, body) => {
    service.finish(body.token, k.id);
    return { ok: true };
  });

  app.use("/api/kiosk", kiosk);

  // ----------------------------------------------------------------- staff
  // Staff signed in to the venue box's admin get a session without the password (SDK 0.7.0).
  const admin = adminRouter({ auth, clientIp: (req) => bg.clientIp(req), trusted: (req) => bg.isStaff(req) });

  // What the counter screen needs, and nothing more: today, finding a member, the live feed, one
  // member's record, changing it, points, clearing a PIN. Mounted for signed-in staff
  // (/api/admin) and for the counter screen (/api/counter, see counterAccess).
  const shared = express.Router();

  shared.get(
    "/today",
    safe(async (_req, res) => {
      const since = dayStart(now(), await venueTimeZone(bg));
      const list = visits.since(since).reverse();
      const shown = list.slice(0, 500);
      const who = await members.getMany([...new Set(shown.map((v) => v.memberId))]);
      const checkIns = [];
      for (const v of shown) {
        // A member deleted since (here or in the box admin) is counted, not listed.
        const m = who.get(v.memberId);
        if (!m) continue;
        checkIns.push({ at: new Date(v.at).toISOString(), memberId: m.id, firstName: m.firstName, contactMasked: contactMasked(m), visit: v.n, firstVisit: v.n === 1 });
      }
      const body: Today = { since: new Date(since).toISOString(), count: list.length, checkIns };
      res.set("Cache-Control", "no-store");
      res.json(body);
    }),
  );

  shared.get(
    "/members",
    safe(async (req, res) => {
      const q = String(req.query.q ?? "").trim().slice(0, 40);
      const digits = q.replace(/[\s().+-]/g, "");
      const query = !q ? {} : /^\d+$/.test(digits) ? { digits } : { name: q };
      const r = await members.search(query, MEMBER_LIST_LIMIT);
      const body: MemberSearch = { total: r.total, members: r.members.map(staffMember) };
      res.set("Cache-Control", "no-store");
      res.json(body);
    }),
  );

  // ---- the counter screen: what just happened, and one member's record.
  shared.get(
    "/live",
    safe(async (req, res) => {
      const gone = new AbortController();
      res.on("close", () => gone.abort());
      const body = await feed.next(String(req.query.run ?? ""), Number(req.query.after ?? -1), o.liveWaitMs ?? 20_000, gone.signal);
      if (!res.writableEnded && !gone.signal.aborted) res.json(body);
    }),
  );

  const staffDetail = async (m: Member): Promise<StaffMemberDetail> => ({
    ...staffMember(m),
    ...(m.handle ? { handle: m.handle } : {}),
    note: m.note ?? "",
    tags: m.tags ?? [],
    birthday: m.birthday ?? null,
    ageCheckedAt: m.ageCheckedAt ?? null,
    blockedReason: m.blockedReason ?? "",
    recentVisits: visits.ofMember(m.id, 10).map((v) => ({ at: new Date(v.at).toISOString(), visit: v.n })),
    pointsLog: [...(m.pointsLog ?? [])].reverse().slice(0, 10),
    editable: (await members.where().catch(() => "local" as const)) === "box" ? "all" : "name",
  });
  const memberParam = async (req: Request, res: Response): Promise<Member | undefined> => {
    const id = String(req.params.id);
    const m = MEMBER_ID.test(id) ? await members.get(id) : undefined;
    if (!m) res.status(404).json({ ok: false, error: "That member is gone." });
    return m;
  };
  /** The box's refusals, in words for staff. 503 (the box away) goes to the error handler. */
  const memberRefusal = (err: unknown, res: Response, about: "edit" | "points"): boolean => {
    if (!(err instanceof MemberError) || err.status >= 500) return false;
    const status = err.status === 404 ? 404 : err.status === 409 ? 409 : 400;
    const error =
      err.status === 404
        ? "That member is gone."
        : err.message === BOX_ONLY_MESSAGE
          ? err.message
          : about === "points" && err.status === 409
            ? "They don't have that many points."
            : err.status === 409
              ? "Another member already has that."
              : "The box didn't take that change. Check the values and try again.";
    res.status(status).json({ ok: false, error });
    return true;
  };

  shared.get(
    "/members/:id",
    safe(async (req, res) => {
      const m = await memberParam(req, res);
      if (m) res.json(await staffDetail(m));
    }),
  );

  shared.patch(
    "/members/:id",
    safe(async (req, res) => {
      const edit = cleanMemberEdit(req.body);
      if (!edit.ok) return void res.status(400).json({ ok: false, error: edit.error });
      if (!(await memberParam(req, res))) return;
      let m: Member | undefined;
      try {
        m = await members.update(String(req.params.id), edit.value);
      } catch (err) {
        if (memberRefusal(err, res, "edit")) return;
        throw err;
      }
      if (!m) return void res.status(404).json({ ok: false, error: "That member is gone." });
      // Which fields, never their values.
      log.info("admin", "member changed by staff", { memberId: m.id, fields: Object.keys(edit.value).join(","), by: res.locals.by ?? "staff" });
      feed.push({ kind: "updated", memberId: m.id });
      res.json(await staffDetail(m));
    }),
  );

  shared.post(
    "/members/:id/points",
    safe(async (req, res) => {
      const change = cleanPointsChange(req.body);
      if (!change.ok) return void res.status(400).json({ ok: false, error: change.error });
      if (!(await memberParam(req, res))) return;
      let m: Member;
      try {
        m = await members.award(String(req.params.id), change.value.points, change.value.note);
      } catch (err) {
        if (memberRefusal(err, res, "points")) return;
        throw err;
      }
      log.info("admin", "points changed by staff", { memberId: m.id, points: change.value.points, by: res.locals.by ?? "staff" });
      feed.push({ kind: "updated", memberId: m.id });
      res.json(await staffDetail(m));
    }),
  );

  // Staff see a full number only by asking for this one member's, and the ask is logged.
  admin.post(
    "/members/:id/reveal",
    safe(async (req, res) => {
      const m = MEMBER_ID.test(String(req.params.id)) ? await members.get(String(req.params.id)) : undefined;
      if (!m) return void res.status(404).json({ ok: false, error: "That member is gone." });
      log.info("privacy", "contact revealed to staff", { memberId: m.id });
      const body: RevealedContact = { phone: m.phone ? formatNational(m.phone) : "", e164: m.phone ?? "", email: m.email ?? "" };
      res.set("Cache-Control", "no-store");
      res.json(body);
    }),
  );

  // A forgotten PIN: staff clear it (the member can set a new one at their next check-in).
  shared.delete(
    "/members/:id/pin",
    safe(async (req, res) => {
      const id = String(req.params.id);
      if (!MEMBER_ID.test(id) || !(await members.get(id))) return void res.status(404).json({ ok: false, error: "That member is gone." });
      await members.clearPin(id);
      log.info("privacy", "PIN cleared by staff", { memberId: id, by: res.locals.by ?? "staff" });
      feed.push({ kind: "updated", memberId: id });
      res.json({ ok: true });
    }),
  );

  admin.delete(
    "/members/:id",
    safe(async (req, res) => {
      const id = String(req.params.id);
      const r = await service.serial(async () => {
        if (!MEMBER_ID.test(id) || !(await members.remove(id))) return null;
        return visits.removeMember(id);
      });
      if (r === null) return void res.status(404).json({ ok: false, error: "That member is gone." });
      log.info("privacy", "member deleted", { memberId: id, visits: r });
      feed.push({ kind: "removed", memberId: id });
      res.json({ ok: true, visitsRemoved: r });
    }),
  );

  admin.post(
    "/export",
    safe(async (req, res) => {
      // A typed confirmation: the export holds every member's full number.
      if (req.body?.confirm !== "export") return void res.status(400).json({ ok: false, error: 'Send { "confirm": "export" } to export the members.' });
      const list = await members.list();
      log.info("privacy", "members exported", { members: list.length });
      res.set("Cache-Control", "no-store");
      res.set("Content-Type", "text/csv; charset=utf-8");
      res.set("Content-Disposition", `attachment; filename="members-${new Date(now()).toISOString().slice(0, 10)}.csv"`);
      res.send(membersCsv(list));
    }),
  );

  const kioskList = (): KioskList => ({ kiosks: kiosks.list().map(staffKiosk), invites: kiosks.invites().map(staffInvite) });

  admin.get("/kiosks", (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.json(kioskList());
  });

  admin.post("/kiosks", (req, res) => {
    const invite = kiosks.invite(req.body?.name);
    if ("error" in invite) return void res.status(409).json({ ok: false, error: invite.error });
    log.info("kiosks", "kiosk link made", { name: invite.name });
    const body: NewKioskInvite = { ...staffInvite(invite), path: `/kiosk?setup=${invite.token}`, code: invite.code };
    res.set("Cache-Control", "no-store");
    res.json({ ok: true, invite: body });
  });

  admin.delete("/kiosks/invites/:id", (req, res) => {
    kiosks.cancelInvite(String(req.params.id));
    res.json({ ok: true, ...kioskList() });
  });

  admin.put(
    "/kiosks/:id",
    safe(async (req, res) => {
      const k = await kiosks.rename(String(req.params.id), req.body?.name);
      if (!k) return void res.status(400).json({ ok: false, error: "Give the kiosk a name." });
      res.json({ ok: true, kiosk: staffKiosk(k) });
    }),
  );

  admin.delete(
    "/kiosks/:id",
    safe(async (req, res) => {
      const id = String(req.params.id);
      if (!(await kiosks.revoke(id))) return void res.status(404).json({ ok: false, error: "That kiosk is already gone." });
      log.info("kiosks", "kiosk revoked", { kioskId: id });
      res.json({ ok: true, ...kioskList() });
    }),
  );

  admin.get(
    "/state",
    safe(async (_req, res) => {
      memberStore.refresh();
      const membersProblem = await memberStore.problem();
      // With a problem the box's members may be out of reach, or the app may still be on its own.
      const where = await members.where().catch(() => "box" as const);
      const body: AdminState = {
        settings: effective(),
        counts: { members: await members.count().catch(() => 0), visits: visits.count(), kiosks: kiosks.list().length },
        onBox: bg.connected,
        members: where,
        membersProblem,
        countryFromVenue: followsVenue(),
        venueHours: (await venueOpen(bg, now())).hours,
      };
      res.set("Cache-Control", "no-store");
      res.json(body);
    }),
  );

  admin.put(
    "/settings",
    safe(async (req, res) => {
      const r = mergeSettings(settings, req.body);
      if (!r.ok) return void res.status(400).json(r);
      settings = r.value;
      // Choosing the venue's own country again means "follow the venue".
      if (req.body?.country !== undefined) countryChosen = req.body.country !== countryOfVenue;
      const { country: _country, ...rest } = settings;
      await json.write(SETTINGS_FILE, countryChosen ? settings : rest);
      log.info("admin", "settings saved");
      // A shorter retention takes effect now, not at the next hourly sweep.
      await sweep();
      res.json({ ok: true, value: effective() });
    }),
  );

  // The kiosk's look: slides and a logo, uploaded as the raw image (re-encoded in media.ts).
  const mediaList = (): MediaList => ({ ...media.list(), maxSlides: MAX_SLIDES, maxUploadMb: MAX_UPLOAD_MB });
  const rawImage = express.raw({ type: () => true, limit: `${MAX_UPLOAD_MB}mb` });
  const upload = (store: (b: Buffer) => Promise<unknown>, what: string) => [
    (req: Request, res: Response, next: (err?: unknown) => void) => {
      const declared = Number(req.get("content-length"));
      if (Number.isFinite(declared) && declared > MAX_UPLOAD_MB * 1024 * 1024) return void res.status(413).json({ ok: false, error: `That image is over ${MAX_UPLOAD_MB} MB.` });
      rawImage(req, res, (err?: unknown) => {
        if (!err) return next();
        const tooBig = (err as { type?: string }).type === "entity.too.large";
        res.status(tooBig ? 413 : 400).json({ ok: false, error: tooBig ? `That image is over ${MAX_UPLOAD_MB} MB.` : "The image didn't arrive in one piece. Try again." });
      });
    },
    safe(async (req: Request, res: Response) => {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) return void res.status(400).json({ ok: false, error: "No image in the upload." });
      try {
        await store(req.body);
      } catch (err) {
        if (err instanceof UploadError) return void res.status(415).json({ ok: false, error: err.message });
        throw err;
      }
      log.info("admin", `${what} uploaded`);
      res.json({ ok: true, ...mediaList() });
    }),
  ];
  admin.get("/media", (_req, res) => void res.json({ ok: true, ...mediaList() }));
  admin.post("/media/slides", ...upload((b) => media.addSlide(b), "slide"));
  admin.post("/media/logo", ...upload((b) => media.setLogo(b), "logo"));
  admin.put(
    "/media/slides/order",
    safe(async (req, res) => {
      if (!(await media.order(req.body?.ids))) return void res.status(400).json({ ok: false, error: "The slides changed meanwhile. Reload the page." });
      res.json({ ok: true, ...mediaList() });
    }),
  );
  admin.delete(
    "/media/slides/:id",
    safe(async (req, res) => {
      if (!(await media.removeSlide(String(req.params.id)))) return void res.status(404).json({ ok: false, error: "That slide is already gone." });
      log.info("admin", "slide deleted");
      res.json({ ok: true, ...mediaList() });
    }),
  );
  admin.delete(
    "/media/logo",
    safe(async (_req, res) => {
      await media.removeLogo();
      res.json({ ok: true, ...mediaList() });
    }),
  );

  admin.use(shared);
  app.use("/api/admin", admin);

  // ---- the counter screen's own way in (SDK 0.27.0): a box screen staff gave the "counter"
  // view, by the box's signed word (bg.screen(req).view), with no password on the device. It
  // gets the shared routes above only: no export, settings, kiosks, media, deleting a member or
  // showing a full number. Signed-in staff may use these routes too.
  const counterAccess = (req: Request): "staff" | "screen" | undefined =>
    auth.isValidSession(bearerToken(req)) ? "staff" : bg.screen(req)?.view === COUNTER_VIEW ? "screen" : undefined;
  const counterApi = express.Router();
  counterApi.use(express.json({ limit: "16kb" }));
  counterApi.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  counterApi.get("/me", (req, res) => void res.json({ access: counterAccess(req) ?? null }));
  counterApi.use((req, res, next) => {
    const who = counterAccess(req);
    if (!who) return void res.status(401).json({ ok: false, error: "This screen isn't the counter screen. Sign in as staff." });
    res.locals.by = who === "staff" ? "staff" : `screen:${bg.screen(req)!.id}`;
    next();
  });
  counterApi.use(shared);
  app.use("/api/counter", counterApi);
  app.use("/api", (_req, res) => void res.status(404).json({ ok: false, error: "Not found." }));

  // ----------------------------------------------------------------- client
  if (hasClient && o.clientDist) {
    serveSpa(app, { dist: o.clientDist, basePath });
  } else {
    log.warn("boot", "client build not found; serving the API only", { path: o.clientDist });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: (e?: unknown) => void) => {
    const status = (err as { status?: number; statusCode?: number }).status ?? (err as { statusCode?: number }).statusCode ?? 500;
    // Never the request body: it may hold a phone number.
    if (err instanceof MemberError && err.status === 503 && !res.headersSent) return void res.status(503).json({ ok: false, error: err.message });
    if (status >= 500) log.error("http", "request failed", { err: String(err) });
    if (!res.headersSent) res.status(status).json({ ok: false, error: status === 404 ? "Not found." : status === 400 ? "That request didn't make sense." : "Something went wrong." });
  });

  return {
    app,
    members: memberStore,
    visits,
    kiosks,
    auth,
    limiter,
    getSettings: effective,
    sweep,
    close: () => {
      feed.close();
      clearInterval(sweeper);
      auth.close();
    },
  };
}
