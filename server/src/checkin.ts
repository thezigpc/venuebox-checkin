// The check-in rules: a typed number becomes a member (new or known) and, unless the same
// number checked in within the repeat window, a visit. A member who chose a PIN has to give it.

import { randomBytes } from "node:crypto";
import { cleanFirstName, isPin, parsePhone, type Settings } from "@checkin/shared";
import { runHooks, type CheckInHooks } from "./hooks.js";
import { MemberError, type Member, type MemberStore } from "./members.js";
import type { VisitLog } from "./visits.js";

const HOUR = 60 * 60_000;
/** How long a kiosk may add to a check-in it just made: the first name, a PIN, a phone link. */
export const VISIT_TOKEN_TTL_MS = 5 * 60_000;

export type CheckInRefusal = "invalid" | "pin-needed" | "pin-wrong" | "pin-locked" | "blocked";

export type CheckInOutcome =
  | { ok: false; reason: CheckInRefusal }
  | {
      ok: true;
      result: "welcome" | "already";
      firstVisit: boolean;
      visit: number;
      member: Member;
      /** Lets this kiosk finish this check-in (see VISIT_TOKEN_TTL_MS). */
      token: string;
      /** A brand-new member: the kiosk may ask their first name. */
      askName: boolean;
    };

type Extra<T> = ({ ok: true } & T) | { ok: false; error: string; status: number };
const TOO_LATE = { ok: false, error: "That took a little too long. You're checked in; try again next time.", status: 410 } as const;

export interface CheckInDeps {
  members: MemberStore;
  visits: VisitLog;
  settings: () => Settings;
  now: () => number;
  /** Told about every new visit (the box event). Must not throw. */
  onVisit?: (info: { visit: number; firstVisit: boolean }) => void;
  hooks?: readonly CheckInHooks[];
}

interface VisitToken {
  memberId: string;
  kioskId: string;
  expiresAt: number;
  askName: boolean;
}

export class CheckInService {
  private queue: Promise<unknown> = Promise.resolve();
  private tokens = new Map<string, VisitToken>();

  constructor(private readonly d: CheckInDeps) {}

  /** One at a time: two kiosks typing the same new number must not make two members. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private issue(memberId: string, kioskId: string, at: number, askName: boolean): string {
    const token = randomBytes(18).toString("base64url");
    this.tokens.set(token, { memberId, kioskId, expiresAt: at + VISIT_TOKEN_TTL_MS, askName });
    return token;
  }

  /** The check-in a token stands for: only on the kiosk that got it, and only for a few minutes. */
  private entry(token: unknown, kioskId: string): VisitToken | undefined {
    const e = typeof token === "string" ? this.tokens.get(token) : undefined;
    return e && e.kioskId === kioskId && e.expiresAt > this.d.now() ? e : undefined;
  }

  checkIn(typed: string, kioskId: string, pin?: string): Promise<CheckInOutcome> {
    return this.exclusive(async () => {
      const s = this.d.settings();
      const phone = parsePhone(typed, s.country);
      if (!phone) return { ok: false, reason: "invalid" } as const;
      const at = this.d.now();

      let member = await this.d.members.findByPhone(phone);
      const isNew = !member;
      if (member?.blocked) return { ok: false, reason: "blocked" } as const;
      if (member?.hasPin && !pin) return { ok: false, reason: "pin-needed" } as const;
      try {
        if (member && member.visitCount > 0 && at - Date.parse(member.lastSeen) < s.repeatWindowHours * HOUR) {
          // No new visit, but still nothing about a member with a PIN until it's given.
          if (member.hasPin && !(await this.d.members.checkPin(member.id, pin!))) return { ok: false, reason: "pin-wrong" } as const;
          return { ok: true, result: "already", firstVisit: false, visit: member.visitCount, member, token: this.issue(member.id, kioskId, at, false), askName: false } as const;
        }
        member ??= await this.d.members.create({ phone }, at);
        member = await this.d.members.recordVisit(member.id, at, { pin });
      } catch (err) {
        if (err instanceof MemberError) {
          if (err.status === 401) return { ok: false, reason: "pin-needed" } as const;
          if (err.status === 429) return { ok: false, reason: "pin-locked" } as const;
          // 403 is a wrong PIN, or staff blocked them a moment ago.
          if (err.status === 403) return { ok: false, reason: pin ? "pin-wrong" : "blocked" } as const;
        }
        throw err;
      }
      const visit = { memberId: member.id, at, n: member.visitCount };
      await this.d.visits.add(visit);

      const firstVisit = visit.n === 1;
      this.d.onVisit?.({ visit: visit.n, firstVisit });
      runHooks(this.d.hooks ?? [], member, visit);
      return { ok: true, result: "welcome", firstVisit, visit: visit.n, member, token: this.issue(member.id, kioskId, at, isNew), askName: isNew } as const;
    });
  }

  /** The first name for a member this kiosk just created: once, so a kiosk can never rename anyone else. */
  setFirstName(token: unknown, kioskId: string, rawName: unknown): Promise<Extra<{ firstName: string; memberId: string }>> {
    return this.exclusive(async () => {
      const name = cleanFirstName(rawName);
      if (!name.ok) return { ok: false, error: name.error, status: 400 } as const;
      const entry = this.entry(token, kioskId);
      if (!entry?.askName) return { ok: false, error: "That took a little too long. You're checked in; tell us your name next time.", status: 410 } as const;
      entry.askName = false;
      const member = await this.d.members.update(entry.memberId, { firstName: name.value });
      if (!member) return { ok: false, error: "That check-in is gone.", status: 410 } as const;
      return { ok: true, firstName: member.firstName, memberId: member.id } as const;
    });
  }

  /** A first PIN for the member who just checked in here. Changing one is for the member's own page, later. */
  setPin(token: unknown, kioskId: string, pin: unknown): Promise<Extra<{ memberId: string }>> {
    return this.exclusive(async () => {
      if (!isPin(pin)) return { ok: false, error: "A PIN is 4 to 8 digits.", status: 400 } as const;
      const entry = this.entry(token, kioskId);
      if (!entry) return TOO_LATE;
      const member = await this.d.members.get(entry.memberId);
      if (!member) return { ok: false, error: "That check-in is gone.", status: 410 } as const;
      if (member.hasPin) return { ok: false, error: "You already have a PIN. Ask staff if you've forgotten it.", status: 409 } as const;
      try {
        await this.d.members.setPin(member.id, pin);
      } catch (err) {
        if (err instanceof MemberError && err.status < 500) return { ok: false, error: "That PIN couldn't be saved. Ask staff.", status: 409 } as const;
        if (err instanceof MemberError) return { ok: false, error: "PINs aren't available on this kiosk.", status: 503 } as const;
        throw err;
      }
      return { ok: true, memberId: member.id } as const;
    });
  }

  /** A one-time link (as a QR) that makes the patron's phone this member's, in every app. */
  async phoneLink(token: unknown, kioskId: string, next?: string): Promise<Extra<{ url: string }>> {
    const entry = this.entry(token, kioskId);
    if (!entry) return TOO_LATE;
    const url = await this.d.members.linkUrl(entry.memberId, next).catch(() => undefined);
    if (!url) return { ok: false, error: "Linking a phone isn't available right now.", status: 503 } as const;
    return { ok: true, url } as const;
  }

  /** The kiosk is done with a check-in (the welcome screen closed): its token stops working. */
  finish(token: unknown, kioskId: string): void {
    if (this.entry(token, kioskId)) this.tokens.delete(token as string);
  }

  /** Runs other member changes (delete) in the same queue as check-ins. */
  serial<T>(fn: () => Promise<T>): Promise<T> {
    return this.exclusive(fn);
  }

  prune(): void {
    const now = this.d.now();
    for (const [token, e] of this.tokens) if (e.expiresAt <= now) this.tokens.delete(token);
  }
}
