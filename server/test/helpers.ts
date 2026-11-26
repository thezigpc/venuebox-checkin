// Test helpers: an in-process app on a free port with its own data dir, a fake box core, and
// pretend screens that keep their cookies like a browser.

import { mkdtempSync, rmSync } from "node:fs";
import http, { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { createApp, type CheckInApp } from "../src/app.js";
import { makeBarGames } from "../src/bargames.js";
import type { CheckInHooks } from "../src/hooks.js";

export const TOKEN = "test-token";

export interface FakeCore {
  url: string;
  events: { type: string; data?: Record<string, unknown> }[];
  close(): Promise<void>;
}

/** A pretend box core: venue context, events and the box's admin password. */
export async function fakeCore(): Promise<FakeCore> {
  const core: FakeCore = { url: "", events: [], close: async () => undefined };
  const srv = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return void res.writeHead(401).end();
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const json = () => (body ? JSON.parse(body) : {});
      if (req.url === "/internal/venue") {
        const theme = { colors: { background: "#0b2a2a", surface: "#12403f", text: "#f2fffd", primary: "#ff4fa3", accent: "#ffd23f" } };
        res.writeHead(200, { "content-type": "application/json" });
        return void res.end(
          JSON.stringify({
            protocol: 1,
            venue: { name: "Test Bar", theme, playUrl: "https://play.testbar.example", timezone: "America/New_York" },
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
  /** The raw Set-Cookie headers of the last response. */
  lastSetCookie: string[];
  get(path: string, headers?: Record<string, string>): Promise<Response>;
  post(path: string, body: unknown, headers?: Record<string, string>): Promise<Response>;
  checkIn(number: string): Promise<Response>;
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
  opts: { coreUrl?: string; token?: string; adminPassword?: string; gameName?: string; clientDist?: string; basePath?: string; dataDir?: string; hooks?: CheckInHooks[]; now?: number } = {},
): Promise<TestApp> {
  const dataDir = opts.dataDir ?? mkdtempSync(path.join(os.tmpdir(), "checkin-test-"));
  // 8 PM in New York.
  const clock = { now: opts.now ?? Date.parse("2026-11-27T01:00:00Z") };
  const bg = makeBarGames({ defaultName: opts.gameName || "Check-in", coreUrl: opts.coreUrl ?? "", token: opts.token ?? "" });
  const checkin = await createApp({
    dataDir,
    bg,
    adminPassword: opts.adminPassword,
    gameName: opts.gameName,
    clientDist: opts.clientDist,
    basePath: opts.basePath,
    hooks: opts.hooks,
    now: () => clock.now,
  });
  const server: Server = createServer(checkin.app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const auth = (token?: string): Record<string, string> => (token ? { authorization: `Bearer ${token}` } : {});
  let staffToken = "";

  const screen = (): Screen => {
    const s: Screen = {
      cookies: new Map(),
      lastSetCookie: [],
      get: (p, headers = {}) => call("GET", p, undefined, headers),
      post: (p, body, headers = {}) => call("POST", p, body, headers),
      checkIn: (number) => s.post("/api/kiosk/checkin", { number }),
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
