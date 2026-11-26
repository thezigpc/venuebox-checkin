// Members: the people who have checked in. ALL member storage sits behind MemberStore.
//
// SEAM (for later): today members live in this app's /data (members.json). They will move to
// the platform's member records in core (planned /internal/members, SDK 0.20.0, behind a
// "members": { "manage": true } scope the venue approves). When that lands, write a
// CoreMemberStore that implements this same interface with calls to core, and swap it in
// where createApp builds the store; nothing else in the app touches members.json.
// Keep this interface small: every method here is one the platform has to offer.
//
// Visits are NOT part of it: they stay in this app (visits.ts). recordVisit is how the member
// record learns about one (core will need lastSeen for "checked in recently").

import { randomBytes } from "node:crypto";
import type { JsonStore } from "@bargames/gamekit/server";
import { cleanFirstName, isE164, type SmsConsent } from "@checkin/shared";

/**
 * SEAM (for later): consent to be texted. Always { status: "none", at: null } in 0.1.0; SMS
 * sign-up will set "pending" when a patron asks and "yes" once they confirm by text.
 */
export interface Consent {
  sms: { status: SmsConsent; at: string | null };
}

export const NO_CONSENT: Consent = { sms: { status: "none", at: null } };

export interface Member {
  id: string;
  /** E.164, e.g. "+18285550142". Personal data: never log it, never put it in an event. */
  phone: string;
  /** "" when the patron skipped it. */
  firstName: string;
  /**
   * SEAM (for later): a public name, unique per venue and moderated (the platform's member
   * API; patron-only apps such as Fantasy show it). Unused in 0.1.0.
   */
  handle?: string;
  firstSeen: string;
  lastSeen: string;
  visitCount: number;
  consent: Consent;
}

export interface MemberQuery {
  /** The number's last digits ("0142"). */
  digits?: string;
  /** Part of the first name, any case. */
  name?: string;
}

export interface MemberStore {
  findByPhone(phone: string): Promise<Member | undefined>;
  get(id: string): Promise<Member | undefined>;
  /** A new member with no visits yet. */
  create(input: { phone: string; firstName?: string }, at: number): Promise<Member>;
  update(id: string, patch: { firstName?: string; consent?: Consent }): Promise<Member | undefined>;
  /** One more visit: bumps visitCount and lastSeen. */
  recordVisit(id: string, at: number): Promise<Member | undefined>;
  /** Most recently seen first. An empty query lists everyone. */
  search(query: MemberQuery, limit: number): Promise<{ total: number; members: Member[] }>;
  remove(id: string): Promise<boolean>;
  /** Everyone, for the owner's export. */
  list(): Promise<Member[]>;
  count(): Promise<number>;
}

const FILE = "members.json";
const ID = /^[a-f0-9]{16}$/;
const iso = (ms: number) => new Date(ms).toISOString();

function consentFromStored(raw: unknown): Consent {
  const sms = (raw as { sms?: { status?: unknown; at?: unknown } } | null)?.sms;
  const status = sms?.status === "pending" || sms?.status === "yes" ? sms.status : "none";
  return { sms: { status, at: status !== "none" && typeof sms?.at === "string" ? sms.at : null } };
}

function membersFromStored(raw: unknown): Member[] {
  const list = raw && typeof raw === "object" ? (raw as { members?: unknown }).members : null;
  if (!Array.isArray(list)) return [];
  const out: Member[] = [];
  const seen = new Set<string>();
  for (const m of list as Partial<Member>[]) {
    if (!m || typeof m.id !== "string" || !ID.test(m.id) || !isE164(m.phone) || seen.has(m.phone)) continue;
    seen.add(m.phone);
    const name = cleanFirstName(m.firstName);
    const firstSeen = typeof m.firstSeen === "string" && !Number.isNaN(Date.parse(m.firstSeen)) ? m.firstSeen : iso(Date.now());
    out.push({
      id: m.id,
      phone: m.phone,
      firstName: name.ok ? name.value : "",
      ...(typeof m.handle === "string" && m.handle ? { handle: m.handle } : {}),
      firstSeen,
      lastSeen: typeof m.lastSeen === "string" && !Number.isNaN(Date.parse(m.lastSeen)) ? m.lastSeen : firstSeen,
      visitCount: Number.isInteger(m.visitCount) && (m.visitCount as number) >= 0 ? (m.visitCount as number) : 0,
      consent: consentFromStored(m.consent),
    });
  }
  return out;
}

/** Members in DATA_DIR/members.json, held in memory and saved (atomically) on every change. */
export class JsonMemberStore implements MemberStore {
  private byId = new Map<string, Member>();
  private byPhone = new Map<string, Member>();
  private saving: Promise<void> = Promise.resolve();

  constructor(private readonly json: JsonStore) {}

  async init(): Promise<void> {
    for (const m of membersFromStored(await this.json.read(FILE))) {
      this.byId.set(m.id, m);
      this.byPhone.set(m.phone, m);
    }
  }

  /** Saves the list as it is when the write runs; writes never overlap. */
  private save(): Promise<void> {
    const next = this.saving.then(() => this.json.write(FILE, { members: [...this.byId.values()] }));
    this.saving = next.catch(() => undefined);
    return next;
  }

  async findByPhone(phone: string): Promise<Member | undefined> {
    return this.byPhone.get(phone);
  }

  async get(id: string): Promise<Member | undefined> {
    return this.byId.get(id);
  }

  async create(input: { phone: string; firstName?: string }, at: number): Promise<Member> {
    if (!isE164(input.phone)) throw new Error("not an E.164 number");
    const existing = this.byPhone.get(input.phone);
    if (existing) return existing;
    const name = cleanFirstName(input.firstName);
    const member: Member = {
      id: randomBytes(8).toString("hex"),
      phone: input.phone,
      firstName: name.ok ? name.value : "",
      firstSeen: iso(at),
      lastSeen: iso(at),
      visitCount: 0,
      consent: structuredClone(NO_CONSENT),
    };
    this.byId.set(member.id, member);
    this.byPhone.set(member.phone, member);
    await this.save();
    return member;
  }

  async update(id: string, patch: { firstName?: string; consent?: Consent }): Promise<Member | undefined> {
    const m = this.byId.get(id);
    if (!m) return undefined;
    if (patch.firstName !== undefined) {
      const name = cleanFirstName(patch.firstName);
      if (!name.ok) throw new Error(name.error);
      m.firstName = name.value;
    }
    if (patch.consent) m.consent = consentFromStored(patch.consent);
    await this.save();
    return m;
  }

  async recordVisit(id: string, at: number): Promise<Member | undefined> {
    const m = this.byId.get(id);
    if (!m) return undefined;
    m.visitCount += 1;
    m.lastSeen = iso(at);
    await this.save();
    return m;
  }

  async search(query: MemberQuery, limit: number): Promise<{ total: number; members: Member[] }> {
    const digits = (query.digits ?? "").replace(/\D/g, "");
    const name = (query.name ?? "").trim().toLocaleLowerCase();
    let found = [...this.byId.values()];
    if (digits) found = found.filter((m) => m.phone.endsWith(digits));
    if (name) found = found.filter((m) => m.firstName.toLocaleLowerCase().includes(name));
    found.sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
    return { total: found.length, members: found.slice(0, limit) };
  }

  async remove(id: string): Promise<boolean> {
    const m = this.byId.get(id);
    if (!m) return false;
    this.byId.delete(id);
    this.byPhone.delete(m.phone);
    await this.save();
    return true;
  }

  async list(): Promise<Member[]> {
    return [...this.byId.values()].sort((a, b) => a.firstSeen.localeCompare(b.firstSeen));
  }

  async count(): Promise<number> {
    return this.byId.size;
  }
}
