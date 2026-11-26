// The check-in rules: a typed number becomes a member (new or known) and, unless the same
// number checked in within the repeat window, a visit.

import { randomBytes } from "node:crypto";
import { cleanFirstName, parsePhone, type Settings } from "@checkin/shared";
import { runHooks, type CheckInHooks } from "./hooks.js";
import type { Member, MemberStore } from "./members.js";
import type { VisitLog } from "./visits.js";

const HOUR = 60 * 60_000;
/** How long a kiosk has to add the first name after a first visit. */
export const NAME_TOKEN_TTL_MS = 5 * 60_000;

export type CheckInOutcome =
  | { ok: false; reason: "invalid" }
  | { ok: true; result: "welcome" | "already"; firstVisit: boolean; visit: number; member: Member; nameToken?: string };

export interface CheckInDeps {
  members: MemberStore;
  visits: VisitLog;
  settings: () => Settings;
  now: () => number;
  /** Told about every new visit (the box event). Must not throw. */
  onVisit?: (info: { visit: number; firstVisit: boolean }) => void;
  hooks?: readonly CheckInHooks[];
}

export class CheckInService {
  private queue: Promise<unknown> = Promise.resolve();
  private nameTokens = new Map<string, { memberId: string; kioskId: string; expiresAt: number }>();

  constructor(private readonly d: CheckInDeps) {}

  /** One at a time: two kiosks typing the same new number must not make two members. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  checkIn(typed: string, kioskId: string): Promise<CheckInOutcome> {
    return this.exclusive(async () => {
      const s = this.d.settings();
      const phone = parsePhone(typed, s.country);
      if (!phone) return { ok: false, reason: "invalid" } as const;
      const at = this.d.now();

      let member = await this.d.members.findByPhone(phone);
      const isNew = !member;
      if (member && member.visitCount > 0 && at - Date.parse(member.lastSeen) < s.repeatWindowHours * HOUR) {
        return { ok: true, result: "already", firstVisit: false, visit: member.visitCount, member } as const;
      }
      member ??= await this.d.members.create({ phone }, at);
      member = (await this.d.members.recordVisit(member.id, at)) ?? member;
      const visit = { memberId: member.id, at, n: member.visitCount };
      await this.d.visits.add(visit);

      const firstVisit = visit.n === 1;
      this.d.onVisit?.({ visit: visit.n, firstVisit });
      runHooks(this.d.hooks ?? [], member, visit);

      let nameToken: string | undefined;
      if (isNew) {
        nameToken = randomBytes(18).toString("base64url");
        this.nameTokens.set(nameToken, { memberId: member.id, kioskId, expiresAt: at + NAME_TOKEN_TTL_MS });
      }
      return { ok: true, result: "welcome", firstVisit, visit: visit.n, member, nameToken } as const;
    });
  }

  /**
   * The first name for a member this kiosk just created. The token works once, only on the
   * kiosk that got it, and only for a few minutes, so a kiosk can never rename anyone else.
   */
  setFirstName(nameToken: unknown, kioskId: string, rawName: unknown): Promise<{ ok: true; firstName: string } | { ok: false; error: string; status: number }> {
    return this.exclusive(async () => {
      const name = cleanFirstName(rawName);
      if (!name.ok) return { ok: false, error: name.error, status: 400 } as const;
      const entry = typeof nameToken === "string" ? this.nameTokens.get(nameToken) : undefined;
      if (!entry || entry.kioskId !== kioskId || entry.expiresAt <= this.d.now()) {
        return { ok: false, error: "That took a little too long. You're checked in; tell us your name next time.", status: 410 } as const;
      }
      this.nameTokens.delete(nameToken as string);
      const member = await this.d.members.update(entry.memberId, { firstName: name.value });
      if (!member) return { ok: false, error: "That check-in is gone.", status: 410 } as const;
      return { ok: true, firstName: member.firstName } as const;
    });
  }

  /** Runs other member changes (delete) in the same queue as check-ins. */
  serial<T>(fn: () => Promise<T>): Promise<T> {
    return this.exclusive(fn);
  }

  prune(): void {
    const now = this.d.now();
    for (const [token, e] of this.nameTokens) if (e.expiresAt <= now) this.nameTokens.delete(token);
  }
}
