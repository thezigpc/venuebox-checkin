// Test helpers: an in-process app on a free port with its own data dir, a fake box core, and
// pretend screens that keep their cookies like a browser.

import { mkdtempSync, rmSync } from "node:fs";
import http, { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { checkPin, hashPin, isMemberId, MemberBook, MemberError, memberView } from "@bargames/sdk";
import { createApp, type CheckInApp } from "../src/app.js";
import { makeBarGames } from "../src/bargames.js";
import type { CheckInHooks } from "../src/hooks.js";

export const TOKEN = "test-token";

export interface FakeCore {
  url: string;
  events: { type: string; data?: Record<string, unknown> }[];
  /** The box's members (the SDK's own MemberBook, as the box runs it). */
  book: MemberBook;
  /** Whether the venue lets Check-in manage members (Settings → Members). */
  manage: boolean;
  /** True plays a box that doesn't answer members calls (500). */
  down: boolean;
  /** False plays a box before 0.34.0: no "several members at once". */
  many: boolean;
  /** The venue's business hours, the same every day (box 0.35.0); undefined: not set. */
  hours?: { open: string; close: string };
  /** Every members call the app made: "POST /internal/members/find". */
  calls: string[];
  close(): Promise<void>;
}

const PIN_TRIES = 5;

/**
 * A pretend box core: venue context, events and the box's admin password. With
 * `members`, also the members API (box 0.33.0); without, an older box (404).
 */
export async function fakeCore(opts: { members?: boolean; manage?: boolean; country?: string; now?: () => number } = {}): Promise<FakeCore> {
  const core: FakeCore = { url: "", events: [], book: new MemberBook(), manage: opts.manage ?? true, down: false, many: true, calls: [], close: async () => undefined };
  const wrong = new Map<string, number>();
  const now = opts.now ?? Date.now;

  /** The same paths and answers as the box (the SDK's mock box is the reference). */
  async function membersApi(method: string, url: string, body: Record<string, unknown>): Promise<[number, unknown]> {
    const p = new URL(url, "http://x").pathname;
    core.calls.push(`${method} ${p}`);
    if (core.down) return [500, { error: "the box is restarting" }];
    if (p === "/internal/members/access") return [200, { read: true, manage: core.manage }];
    if (!core.manage) return [403, { error: "The venue hasn't allowed this app to manage members." }];
    const book = core.book;
    if (p === "/internal/members/find") {
      const m = book.find({ phone: body.phone as string | undefined, email: body.email as string | undefined });
      return [200, { member: m ? memberView(m) : null }];
    }
    if (p === "/internal/members/count") return [200, { count: book.count() }];
    if (p === "/internal/members/many" && core.many) return [200, { members: book.getMany(body.ids).map(memberView) }];
    if (p === "/internal/members/search") {
      const r = book.search(body, Number(body.limit) || 50);
      return [200, { total: r.total, members: r.members.map(memberView) }];
    }
    if (p === "/internal/members/import") return [200, book.import(Array.isArray(body.members) ? body.members : [])];
    if (p === "/internal/members" && method === "GET") return [200, { members: book.list().map(memberView) }];
    if (p === "/internal/members" && method === "POST") {
      const before = book.count();
      const m = book.create(body as { phone?: string }, now());
      return [200, { member: memberView(m), created: book.count() > before }];
    }
    const one = /^\/internal\/members\/([^/]+)(?:\/(visit|pin|link|points))?$/.exec(p);
    const m = one && isMemberId(one[1]) ? book.get(one[1]) : undefined;
    if (!one || !m) return [404, { error: "no such member" }];
    /** A PIN guess: five wrong ones lock it. */
    const guess = async (pin: unknown): Promise<"ok" | "wrong" | "locked"> => {
      if ((wrong.get(m.id) ?? 0) >= PIN_TRIES) return "locked";
      if (await checkPin(m.pin, pin)) return wrong.delete(m.id), "ok";
      wrong.set(m.id, (wrong.get(m.id) ?? 0) + 1);
      return "wrong";
    };
    if (!one[2]) {
      if (method === "GET") return [200, { member: memberView(m) }];
      if (method === "PATCH") return [200, { member: memberView(book.update(m.id, body)) }];
      if (method === "DELETE") return [200, { ok: book.remove(m.id) }];
    }
    if (one[2] === "visit" && method === "POST") {
      if (m.pin && body.override !== true) {
        if (body.pin === undefined || body.pin === "") return [401, { error: "This member has a PIN." }];
        const g = await guess(body.pin);
        if (g !== "ok") return g === "locked" ? [429, { error: "Too many wrong PINs." }] : [403, { error: "Wrong PIN." }];
      }
      const after = book.recordVisit(m.id, now());
      return [200, { member: memberView(after), visit: after.visitCount }];
    }
    if (one[2] === "pin") {
      if (method === "POST") {
        const g = await guess(body.pin);
        return g === "locked" ? [429, { error: "Too many wrong PINs." }] : [200, { ok: g === "ok" }];
      }
      if (m.pin && body.override !== true && !(await checkPin(m.pin, body.currentPin))) return [403, { error: "Wrong PIN." }];
      book.setPin(m.id, method === "DELETE" ? null : await hashPin(String(body.pin ?? "")));
      wrong.delete(m.id);
      return [200, { ok: true }];
    }
    if (one[2] === "points" && method === "POST") return [200, { member: memberView(book.award(m.id, { points: Number(body.points), ...(body.note ? { note: String(body.note) } : {}) }, "checkin", now())) }];
    if (one[2] === "link" && method === "POST") return [200, { url: `https://play.testbar.example/__bargames/member?t=one-time-${m.id}${body.next ? `&next=${encodeURIComponent(String(body.next))}` : ""}`, expiresAt: new Date(now() + 600_000).toISOString() }];
    return [404, { error: "not found" }];
  }

  const srv = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return void res.writeHead(401).end();
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const json = () => (body ? JSON.parse(body) : {});
      if (opts.members && req.url?.startsWith("/internal/members")) {
        return void membersApi(req.method ?? "GET", req.url, json())
          .catch((err: unknown): [number, unknown] => (err instanceof MemberError ? [err.status, { error: err.message }] : [500, { error: String(err) }]))
          .then(([status, out]) => {
            res.writeHead(status, { "content-type": "application/json" });
            res.end(JSON.stringify(out));
          });
      }
      if (req.url === "/internal/venue") {
        const theme = { colors: { background: "#0b2a2a", surface: "#12403f", text: "#f2fffd", primary: "#ff4fa3", accent: "#ffd23f" } };
        res.writeHead(200, { "content-type": "application/json" });
        return void res.end(
          JSON.stringify({
            protocol: 1,
            venue: {
              name: "Test Bar",
              theme,
              playUrl: "https://play.testbar.example",
              timezone: "America/New_York",
              hoursSupported: true,
              ...(core.hours ? { hours: Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((d) => [d, core.hours])) } : {}),
              ...(opts.country ? { country: opts.country } : {}),
            },
            game: { id: "checkin", displayName: "Check-in at Test Bar", theme, publicUrl: "https://play.testbar.example/checkin" },
            standalone: false,
            generatedAt: new Date().toISOString(),
          }),
        );
      }
      if (req.url === "/internal/events") {
        core.events.push(json());
        return void res.writeHead(204).end();
      }
      if (req.url === "/internal/venue-password") {
        res.writeHead(200, { "content-type": "application/json" });
        return void res.end(JSON.stringify({ ok: json().password === "box-password" }));
      }
      res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  core.url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  core.close = () => new Promise((r) => srv.close(() => r()));
  return core;
}

/** A pretend screen: keeps the cookies the server sets, as a browser would. */
export interface Screen {
  cookies: Map<string, string>;
  /** Sent with every check-in (the gateway's headers for a box screen). */
  headers: Record<string, string>;
  /** The raw Set-Cookie headers of the last response. */
  lastSetCookie: string[];
  get(path: string, headers?: Record<string, string>): Promise<Response>;
  post(path: string, body: unknown, headers?: Record<string, string>): Promise<Response>;
  checkIn(number: string, pin?: string): Promise<Response>;
}

export interface TestApp {
  url: string;
  checkin: CheckInApp;
  dataDir: string;
  clock: { now: number };
  get(path: string, token?: string, headers?: Record<string, string>): Promise<Response>;
  send(method: string, path: string, body: unknown, token?: string, headers?: Record<string, string>): Promise<Response>;
  /** Sets the admin password up (standalone) and returns a session token. */
  login(): Promise<string>;
  /** A screen with no cookies. */
  screen(): Screen;
  /** Staff add a kiosk and a new screen opens its link: a working kiosk. */
  kiosk(name?: string): Promise<Screen>;
  stop(): Promise<void>;
}

export const HOUR = 60 * 60_000;
export const DAY = 24 * HOUR;
export const json = async <T>(r: Response | Promise<Response>) => (await (await r).json()) as T;

export async function startApp(
  opts: { coreUrl?: string; token?: string; adminPassword?: string; gameName?: string; clientDist?: string; basePath?: string; dataDir?: string; hooks?: CheckInHooks[]; now?: number; liveWaitMs?: number } = {},
): Promise<TestApp> {
  const dataDir = opts.dataDir ?? mkdtempSync(path.join(os.tmpdir(), "checkin-test-"));
  // 8 PM in New York.
  const clock = { now: opts.now ?? Date.parse("2026-11-27T01:00:00Z") };
  const bg = makeBarGames({ defaultName: opts.gameName || "Check-in", coreUrl: opts.coreUrl ?? "", token: opts.token ?? "", venueTtlMs: 0 });
  const checkin = await createApp({
    dataDir,
    bg,
    adminPassword: opts.adminPassword,
    gameName: opts.gameName,
    clientDist: opts.clientDist,
    basePath: opts.basePath,
    hooks: opts.hooks,
    now: () => clock.now,
    liveWaitMs: opts.liveWaitMs ?? 2000,
  });
  const server: Server = createServer(checkin.app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const auth = (token?: string): Record<string, string> => (token ? { authorization: `Bearer ${token}` } : {});
  let staffToken = "";

  const screen = (): Screen => {
    const s: Screen = {
      cookies: new Map(),
      headers: {},
      lastSetCookie: [],
      get: (p, headers = {}) => call("GET", p, undefined, headers),
      post: (p, body, headers = {}) => call("POST", p, body, headers),
      checkIn: (number, pin) => s.post("/api/kiosk/checkin", { number, ...(pin ? { pin } : {}) }, s.headers),
    };
    async function call(method: string, p: string, body: unknown, headers: Record<string, string>): Promise<Response> {
      const cookie = [...s.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
      const res = await fetch(url + p, {
        method,
        headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      s.lastSetCookie = res.headers.getSetCookie();
      for (const line of s.lastSetCookie) {
        const [pair] = line.split(";");
        const eq = pair.indexOf("=");
        const name = pair.slice(0, eq).trim();
        const value = pair.slice(eq + 1).trim();
        if (!value || /max-age=0/i.test(line)) s.cookies.delete(name);
        else s.cookies.set(name, value);
      }
      return res;
    }
    return s;
  };

  const t: TestApp = {
    url,
    checkin,
    dataDir,
    clock,
    get: (p, token, headers = {}) => fetch(url + p, { headers: { ...auth(token), ...headers } }),
    send: (method, p, body, token, headers = {}) =>
      body === null
        ? fetch(url + p, { method, headers: { ...auth(token), ...headers } })
        : fetch(url + p, { method, headers: { "content-type": "application/json", ...auth(token), ...headers }, body: JSON.stringify(body) }),
    async login() {
      if (staffToken) return staffToken;
      const r = await t.send("POST", "/api/admin/setup", { password: "correct horse battery" });
      const body = (await r.json()) as { ok: boolean; token?: string; error?: string };
      if (body.token) return (staffToken = body.token);
      const l = (await (await t.send("POST", "/api/admin/login", { password: "correct horse battery" })).json()) as { token?: string; error?: string };
      if (!l.token) throw new Error(`login failed: ${body.error} / ${l.error}`);
      return (staffToken = l.token);
    },
    screen,
    async kiosk(name = "Front door") {
      const token = await t.login();
      const made = await json<{ invite: { path: string } }>(t.send("POST", "/api/admin/kiosks", { name }, token));
      const s = screen();
      const r = await s.post("/api/kiosk/claim", { token: new URL(made.invite.path, url).searchParams.get("setup") });
      if (r.status !== 200) throw new Error(`kiosk setup failed: ${r.status}`);
      return s;
    },
    async stop() {
      checkin.close();
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      if (!opts.dataDir) rmSync(dataDir, { recursive: true, force: true });
    },
  };
  return t;
}
