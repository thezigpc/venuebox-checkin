// Kiosks: the only screens that may check people in. The app's pages are on the public
// internet, so "anyone who can open /kiosk" is not good enough.
//
// Staff press "Add a kiosk" and get a one-time link (and the same thing as a short code to
// type). Opening the link on a screen, or typing the code there, swaps it for a long-lived
// cookie signed with a secret that never leaves /data. The cookie names the kiosk; revoking
// the kiosk (or deleting kiosks.json) makes the cookie worthless.

import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import type { JsonStore } from "@bargames/gamekit/server";

export const KIOSK_COOKIE = "checkin_kiosk";
/** Chromium caps cookie lifetimes at 400 days; the kiosk page renews it on every load. */
export const KIOSK_COOKIE_MAX_AGE_S = 400 * 24 * 60 * 60;
export const INVITE_TTL_MS = 15 * 60_000;
export const MAX_KIOSKS = 50;
export const MAX_INVITES = 10;
export const MAX_KIOSK_NAME = 40;

export interface Kiosk {
  id: string;
  name: string;
  createdAt: string;
  lastCheckInAt: string | null;
}

export interface KioskInvite {
  id: string;
  name: string;
  /** In the link: 32 random bytes. */
  token: string;
  /** To type on the screen: 8 digits. */
  code: string;
  expiresAt: number;
}

interface Stored {
  secret: string;
  kiosks: Kiosk[];
}

const FILE = "kiosks.json";
const ID = /^[a-f0-9]{16}$/;

export function cleanKioskName(raw: unknown): string {
  return typeof raw === "string" ? raw.replace(/\s+/g, " ").trim().slice(0, MAX_KIOSK_NAME) : "";
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export class KioskRegistry {
  private secret = "";
  private kiosks: Kiosk[] = [];
  private pending: KioskInvite[] = [];
  private lastSaved = 0;

  constructor(
    private readonly json: JsonStore,
    private readonly now: () => number = Date.now,
  ) {}

  async init(): Promise<void> {
    const raw = await this.json.read<Partial<Stored>>(FILE);
    this.secret = typeof raw?.secret === "string" && /^[a-f0-9]{64}$/.test(raw.secret) ? raw.secret : "";
    this.kiosks = [];
    if (this.secret && Array.isArray(raw?.kiosks)) {
      for (const k of raw.kiosks as Partial<Kiosk>[]) {
        if (!k || typeof k.id !== "string" || !ID.test(k.id)) continue;
        this.kiosks.push({
          id: k.id,
          name: cleanKioskName(k.name) || "Kiosk",
          createdAt: typeof k.createdAt === "string" ? k.createdAt : new Date(this.now()).toISOString(),
          lastCheckInAt: typeof k.lastCheckInAt === "string" ? k.lastCheckInAt : null,
        });
      }
    }
    if (!this.secret) {
      // First run (or a damaged file): a new secret, which also ends every old cookie.
      this.secret = randomBytes(32).toString("hex");
      await this.save();
    }
  }

  private async save(): Promise<void> {
    this.lastSaved = this.now();
    await this.json.write(FILE, { secret: this.secret, kiosks: this.kiosks } satisfies Stored);
  }

  list(): Kiosk[] {
    return [...this.kiosks];
  }

  invites(): KioskInvite[] {
    this.pending = this.pending.filter((i) => i.expiresAt > this.now());
    return [...this.pending];
  }

  /** "Add a kiosk": a one-time link token and code, good for 15 minutes. */
  invite(rawName: unknown): KioskInvite | { error: string } {
    if (this.kiosks.length >= MAX_KIOSKS) return { error: `That's the most kiosks (${MAX_KIOSKS}). Revoke one first.` };
    const open = this.invites();
    if (open.length >= MAX_INVITES) return { error: "Several kiosks are still waiting to be set up. Finish or cancel one first." };
    let code = "";
    do code = String(randomInt(0, 100_000_000)).padStart(8, "0");
    while (open.some((i) => i.code === code));
    const invite: KioskInvite = {
      id: randomBytes(8).toString("hex"),
      name: cleanKioskName(rawName) || `Kiosk ${this.kiosks.length + open.length + 1}`,
      token: randomBytes(32).toString("base64url"),
      code,
      expiresAt: this.now() + INVITE_TTL_MS,
    };
    this.pending.push(invite);
    return invite;
  }

  cancelInvite(id: string): boolean {
    const before = this.pending.length;
    this.pending = this.pending.filter((i) => i.id !== id);
    return this.pending.length < before;
  }

  /** Swaps a link token or a typed code for a kiosk. Each works once. */
  async claim(by: { token?: unknown; code?: unknown }): Promise<Kiosk | undefined> {
    const open = this.invites();
    const token = typeof by.token === "string" ? by.token : "";
    const code = typeof by.code === "string" ? by.code.replace(/\D/g, "") : "";
    // Compare against every open invite, so timing doesn't say which one came close.
    let match: KioskInvite | undefined;
    for (const i of open) {
      if ((token && safeEqual(token, i.token)) || (code && safeEqual(code, i.code))) match = i;
    }
    if (!match) return undefined;
    this.pending = this.pending.filter((i) => i !== match);
    const kiosk: Kiosk = { id: randomBytes(8).toString("hex"), name: match.name, createdAt: new Date(this.now()).toISOString(), lastCheckInAt: null };
    this.kiosks.push(kiosk);
    await this.save();
    return kiosk;
  }

  private sign(id: string): string {
    return createHmac("sha256", Buffer.from(this.secret, "hex")).update(`checkin-kiosk.v1.${id}`).digest("base64url");
  }

  /** The cookie value for a kiosk. */
  cookieFor(kiosk: Kiosk): string {
    return `v1.${kiosk.id}.${this.sign(kiosk.id)}`;
  }

  /** The kiosk a cookie value names: signed by this app's secret and not revoked. */
  verify(value: string | undefined): Kiosk | undefined {
    if (!value || value.length > 200) return undefined;
    const [version, id, sig, ...rest] = value.split(".");
    if (version !== "v1" || !id || !sig || rest.length || !ID.test(id)) return undefined;
    if (!safeEqual(sig, this.sign(id))) return undefined;
    return this.kiosks.find((k) => k.id === id);
  }

  async rename(id: string, rawName: unknown): Promise<Kiosk | undefined> {
    const k = this.kiosks.find((x) => x.id === id);
    const name = cleanKioskName(rawName);
    if (!k || !name) return undefined;
    k.name = name;
    await this.save();
    return k;
  }

  async revoke(id: string): Promise<boolean> {
    const before = this.kiosks.length;
    this.kiosks = this.kiosks.filter((k) => k.id !== id);
    if (this.kiosks.length === before) return false;
    await this.save();
    return true;
  }

  /** Notes a kiosk's latest check-in (saved at most once a minute). */
  async used(id: string): Promise<void> {
    const k = this.kiosks.find((x) => x.id === id);
    if (!k) return;
    k.lastCheckInAt = new Date(this.now()).toISOString();
    if (this.now() - this.lastSaved >= 60_000) await this.save();
  }
}

/** One cookie out of a Cookie header. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}
