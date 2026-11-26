// The HTTP app. Built by a function so tests can run it in-process with their own data dir.
//
// Kiosk:  /api/kiosk/*  a screen learns whether it's a kiosk, becomes one (one-time link or
//         code), and checks people in. Everything but "me" and "claim" needs the kiosk cookie.
// Staff:  /api/admin/*  behind the kit's admin sign-in (box staff sign-in, the box's password,
//         or the app's own password standalone): today, members, kiosks, settings, export.
//
// Phone numbers are personal data. They are never logged and never sent in an event, and the
// only response that carries a full one is the staff's "reveal" (and the owner's export).

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import express, { type Request, type Response } from "express";
import type { BarGames } from "@bargames/sdk/server";
import { adminRouter, createAdminAuth, createJsonStore, log, serveSpa, type AdminAuth } from "@bargames/gamekit/server";
import path from "node:path";
import {
  dayStart,
  DEFAULT_NAME,
  formatNational,
  maskPhone,
  mergeSettings,
  settingsFromStored,
  type AdminState,
  type CheckInResponse,
  type KioskList,
  type KioskState,
  type MemberSearch,
  type NewKioskInvite,
  type PublicConfig,
  type RevealedPhone,
  type Settings,
  type StaffKiosk,
  type StaffMember,
  type Today,
} from "@checkin/shared";
import { CHECKED_IN_EVENT, venueName, venueTimeZone } from "./bargames.js";
import { CheckInService } from "./checkin.js";
import type { CheckInHooks } from "./hooks.js";
import { KIOSK_COOKIE, KIOSK_COOKIE_MAX_AGE_S, KioskRegistry, readCookie, type Kiosk, type KioskInvite } from "./kiosks.js";
import { JsonMemberStore, type Member, type MemberStore } from "./members.js";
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
  /** SEAM (for later): rewards, a POS connector, SMS. Empty in 0.1.0. */
  hooks?: readonly CheckInHooks[];
}

export interface CheckInApp {
  app: express.Express;
  members: MemberStore;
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
const MEMBER_LIST_LIMIT = 50;
const MEMBER_ID = /^[a-f0-9]{16}$/;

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
  const rows = [["phone", "first_name", "first_seen", "last_seen", "visits", "sms_consent"].join(",")];
  for (const m of members) {
    // The phone is E.164 ("+1828…"): digits after a +, so it can't be a formula; keep it as is.
    rows.push([m.phone, csvCell(m.firstName), m.firstSeen, m.lastSeen, m.visitCount, m.consent.sms.status].join(","));
  }
  return rows.join("\r\n") + "\r\n";
}

export async function createApp(o: AppOptions): Promise<CheckInApp> {
  const bg = o.bg;
  const now = o.now ?? Date.now;
  const json = createJsonStore(o.dataDir);

  let settings = settingsFromStored(await json.read(SETTINGS_FILE));
  // All member storage is behind MemberStore (members.ts): this is the one place it's chosen.
  const memberStore = new JsonMemberStore(json);
  await memberStore.init();
  const members: MemberStore = memberStore;
  const visits = new VisitLog(o.dataDir);
  await visits.init();
  const kiosks = new KioskRegistry(json, now);
  await kiosks.init();
  const limiter = new WindowLimiter(now);

  const service = new CheckInService({
    members,
    visits,
    settings: () => settings,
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
    limiter.prune(CLAIM_WINDOW);
    service.prune();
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
  /**
   * The kiosk behind a request, or undefined. THE one place that decides "is this a kiosk".
   * SEAM (for later): SDK 0.20.0 plans bg.screen(req) for the box's own screens (a gateway
   * header, x-bargames-screen). A box screen staff ticked as a kiosk gets accepted here, with
   * no cookie of ours.
   */
  function isKiosk(req: Request): Kiosk | undefined {
    return kiosks.verify(readCookie(req.headers.cookie, KIOSK_COOKIE));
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

  const staffMember = (m: Member): StaffMember => ({
    id: m.id,
    firstName: m.firstName,
    phoneMasked: maskPhone(m.phone),
    firstSeen: m.firstSeen,
    lastSeen: m.lastSeen,
    visitCount: m.visitCount,
    smsConsent: m.consent.sms.status,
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
      const had = readCookie(req.headers.cookie, KIOSK_COOKIE) !== undefined;
      // Renewed on each page load; a revoked or forged cookie is cleared.
      if (k && req.query.renew === "1") res.append("Set-Cookie", kioskCookie(req, kiosks.cookieFor(k), KIOSK_COOKIE_MAX_AGE_S));
      else if (!k && had) res.append("Set-Cookie", kioskCookie(req, "", 0));
      const body: KioskState = { kiosk: k ? { name: k.name } : null, gameName: await displayName(), country: settings.country, build };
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
      res.json({ ok: true, kiosk: { name: k.name } });
    }),
  );

  const NOT_KIOSK: CheckInResponse = { ok: false, code: "not-kiosk", error: "This screen isn't set up as a check-in kiosk." };

  kiosk.post(
    "/checkin",
    safe(async (req, res) => {
      const k = isKiosk(req);
      if (!k) return void res.status(403).json(NOT_KIOSK);
      if (!limiter.take(`checkin:${k.id}`, CHECKINS_PER_MINUTE, MINUTE)) {
        const body: CheckInResponse = { ok: false, code: "slow-down", error: "One moment, then try again." };
        return void res.status(429).json(body);
      }
      const typed = typeof req.body?.number === "string" ? req.body.number : "";
      const r = await service.checkIn(typed, k.id);
      if (!r.ok) {
        const body: CheckInResponse = { ok: false, code: "invalid", error: "That doesn't look like a phone number. Check it and try again." };
        return void res.status(400).json(body);
      }
      if (r.result === "welcome") {
        void kiosks.used(k.id).catch(() => undefined);
        log.info("checkin", "checked in", { memberId: r.member.id, visit: r.visit, firstVisit: r.firstVisit, kioskId: k.id });
      }
      // Only this patron's own first name and visit count go back to the screen.
      const body: CheckInResponse = { ok: true, result: r.result, firstVisit: r.firstVisit, visit: r.visit, firstName: r.member.firstName, nameToken: r.nameToken };
      res.json(body);
    }),
  );

  kiosk.post(
    "/name",
    safe(async (req, res) => {
      const k = isKiosk(req);
      if (!k) return void res.status(403).json(NOT_KIOSK);
      const r = await service.setFirstName(req.body?.nameToken, k.id, req.body?.firstName);
      if (!r.ok) return void res.status(r.status).json({ ok: false, error: r.error });
      res.json(r);
    }),
  );

  app.use("/api/kiosk", kiosk);

  // ----------------------------------------------------------------- staff
  // Staff signed in to the venue box's admin get a session without the password (SDK 0.7.0).
  const admin = adminRouter({ auth, clientIp: (req) => bg.clientIp(req), trusted: (req) => bg.isStaff(req) });

  admin.get(
    "/today",
    safe(async (_req, res) => {
      const since = dayStart(now(), await venueTimeZone(bg));
      const list = visits.since(since).reverse();
      const checkIns = [];
      for (const v of list.slice(0, 500)) {
        const m = await members.get(v.memberId);
        if (!m) continue;
        checkIns.push({ at: new Date(v.at).toISOString(), memberId: m.id, firstName: m.firstName, phoneMasked: maskPhone(m.phone), visit: v.n, firstVisit: v.n === 1 });
      }
      const body: Today = { since: new Date(since).toISOString(), count: list.length, checkIns };
      res.set("Cache-Control", "no-store");
      res.json(body);
    }),
  );

  admin.get(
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

  // Staff see a full number only by asking for this one member's, and the ask is logged.
  admin.post(
    "/members/:id/reveal",
    safe(async (req, res) => {
      const m = MEMBER_ID.test(String(req.params.id)) ? await members.get(String(req.params.id)) : undefined;
      if (!m) return void res.status(404).json({ ok: false, error: "That member is gone." });
      log.info("privacy", "phone number revealed to staff", { memberId: m.id });
      const body: RevealedPhone = { phone: formatNational(m.phone), e164: m.phone };
      res.set("Cache-Control", "no-store");
      res.json(body);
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
      const body: AdminState = {
        settings,
        counts: { members: await members.count(), visits: visits.count(), kiosks: kiosks.list().length },
        onBox: bg.connected,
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
      await json.write(SETTINGS_FILE, settings);
      log.info("admin", "settings saved");
      // A shorter retention takes effect now, not at the next hourly sweep.
      await sweep();
      res.json(r);
    }),
  );

  app.use("/api/admin", admin);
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
    if (status >= 500) log.error("http", "request failed", { err: String(err) });
    if (!res.headersSent) res.status(status).json({ ok: false, error: status === 404 ? "Not found." : status === 400 ? "That request didn't make sense." : "Something went wrong." });
  });

  return {
    app,
    members,
    visits,
    kiosks,
    auth,
    limiter,
    getSettings: () => settings,
    sweep,
    close: () => {
      clearInterval(sweeper);
      auth.close();
    },
  };
}
