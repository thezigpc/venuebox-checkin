// Members: the people who have checked in. ALL member storage sits behind MemberStore.
//
// On a box whose venue allowed it (Settings → Members; manifest "members": { "manage": true },
// SDK 0.22.0, 0.23.0) members live in the box's core, shared with every app: CoreMemberStore.
// Anywhere else (standalone, an older box, a venue that hasn't said yes) they live in this
// app's /data (members.json): JsonMemberStore. VenueMemberStore picks between the two and
// moves the local members to the box once, the first time the box says yes.
//
// Visits are NOT part of it: they stay in this app (visits.ts). recordVisit is how the member
// record learns about one.

import { randomBytes } from "node:crypto";
import { MAX_MANY, MemberError, type MemberPatch, type MemberView } from "@bargames/sdk";
import type { MembersApi } from "@bargames/sdk/server";
import { log, type JsonStore } from "@bargames/gamekit/server";
import { cleanFirstName, isE164, type ContactConsent, type MemberEdit } from "@checkin/shared";

export { MemberError };

/** Consent to be contacted. Nothing in the app sets it yet (SMS sign-up comes later). */
export interface Consent {
  sms: { status: ContactConsent; at: string | null };
  email: { status: ContactConsent; at: string | null };
}

export const NO_CONSENT: Consent = { sms: { status: "none", at: null }, email: { status: "none", at: null } };

/** A member as this app uses one. The box's record has more (tags, birthday, POS links). */
export interface Member {
  id: string;
  /** E.164, e.g. "+18285550142". Personal data: never log it, never put it in an event. */
  phone?: string;
  /** Personal data, like the phone. A member has a phone, an email, or both. */
  email?: string;
  /** "" when the patron skipped it. */
  firstName: string;
  nickname?: string;
  handle?: string;
  firstSeen: string;
  lastSeen: string;
  visitCount: number;
  consent: Consent;
  points: number;
  /** They chose a PIN: a check-in needs it. Only the box keeps PINs. */
  hasPin: boolean;
  /** Blocked by staff (in the box admin): can't check in. */
  blocked: boolean;
  /** The rest is only the box's (staff edit it on the counter screen). */
  note?: string;
  tags?: string[];
  birthday?: { month: number; day: number };
  ageCheckedAt?: string;
  blockedReason?: string;
  pointsLog?: { at: string; delta: number; note?: string; by: string }[];
}

/** Said when staff try to change what only the box's members keep. */
export const BOX_ONLY_MESSAGE = "Only the box's members have that. Allow Check-in under Settings → Members in the box admin.";

export interface MemberQuery {
  /** The number's last digits ("0142"). */
  digits?: string;
  /** Part of a name (on a box also the nickname, handle or email), any case. */
  name?: string;
}

export interface MemberStore {
  /** Where members are kept right now. */
  where(): Promise<"box" | "local">;
  findByPhone(phone: string): Promise<Member | undefined>;
  get(id: string): Promise<Member | undefined>;
  /** Several at once (today's list); ids that are gone are left out. */
  getMany(ids: readonly string[]): Promise<Map<string, Member>>;
  /** A new member with no visits yet. */
  create(input: { phone: string; firstName?: string }, at: number): Promise<Member>;
  /** Staff's edits (the counter screen) and the first name typed at the kiosk. Off the box only the first name (MemberError 409). */
  update(id: string, patch: MemberEdit): Promise<Member | undefined>;
  /** Points added, or taken below zero (never below 0: MemberError 409). The box only. */
  award(id: string, points: number, note?: string): Promise<Member>;
  /**
   * One more visit: bumps visitCount and lastSeen. Throws MemberError: 401 the member has a
   * PIN and none was given, 403 wrong PIN or blocked, 429 too many wrong PINs, 404 gone.
   */
  recordVisit(id: string, at: number, opts?: { pin?: string }): Promise<Member>;
  /** True when it's their PIN. Throws MemberError 429 once the box has locked it. */
  checkPin(id: string, pin: string): Promise<boolean>;
  /** A first PIN for a member who has none. */
  setPin(id: string, pin: string): Promise<void>;
  /** Staff clear a forgotten PIN. */
  clearPin(id: string): Promise<void>;
  /** A one-time link that makes the phone that opens it this member's; undefined off a box. `next`: the path in this app to land on. */
  linkUrl(id: string, next?: string): Promise<string | undefined>;
  /** Most recently seen first. An empty query lists everyone. */
  search(query: MemberQuery, limit: number): Promise<{ total: number; members: Member[] }>;
  remove(id: string): Promise<boolean>;
  /** Everyone, for the owner's export. */
  list(): Promise<Member[]>;
  count(): Promise<number>;
}

const FILE = "members.json";
const MOVED_FILE = "members-moved.json";
const ID = /^[a-f0-9]{16}$/;
const iso = (ms: number) => new Date(ms).toISOString();

function oneConsent(raw: unknown): { status: ContactConsent; at: string | null } {
  const c = raw as { status?: unknown; at?: unknown } | null | undefined;
  const status = c?.status === "pending" || c?.status === "yes" ? c.status : "none";
  return { status, at: status !== "none" && typeof c?.at === "string" ? c.at : null };
}

function consentFromStored(raw: unknown): Consent {
  const c = raw as { sms?: unknown; email?: unknown } | null | undefined;
  return { sms: oneConsent(c?.sms), email: oneConsent(c?.email) };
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
      points: 0,
      hasPin: false,
      blocked: false,
    });
  }
  return out;
}

/**
 * Members in DATA_DIR/members.json, held in memory and saved (atomically) on every change.
 * Phone numbers only; no PINs, points or phone links (those are the box's).
 */
export class JsonMemberStore implements MemberStore {
  private byId = new Map<string, Member>();
  private byPhone = new Map<string, Member>();
  private saving: Promise<void> = Promise.resolve();

  constructor(private readonly json: JsonStore) {}

  async init(): Promise<void> {
    for (const m of membersFromStored(await this.json.read(FILE))) {
      this.byId.set(m.id, m);
      this.byPhone.set(m.phone!, m);
    }
  }

  /** Saves the list as it is when the write runs; writes never overlap. */
  private save(): Promise<void> {
    const next = this.saving.then(() =>
      this.json.write(FILE, {
        // What's stored is what 0.1.0 stored, so an older version can still read the file.
        members: [...this.byId.values()].map(({ points: _p, hasPin: _h, blocked: _b, ...m }) => m),
      }),
    );
    this.saving = next.catch(() => undefined);
    return next;
  }

  get size(): number {
    return this.byId.size;
  }

  /** Forgets everyone (after they moved to the box). */
  async clear(): Promise<void> {
    this.byId.clear();
    this.byPhone.clear();
    await this.save();
  }

  async where(): Promise<"local"> {
    return "local";
  }

  async findByPhone(phone: string): Promise<Member | undefined> {
    return this.byPhone.get(phone);
  }

  async get(id: string): Promise<Member | undefined> {
    return this.byId.get(id);
  }

  async getMany(ids: readonly string[]): Promise<Map<string, Member>> {
    const out = new Map<string, Member>();
    for (const id of ids) {
      const m = this.byId.get(id);
      if (m) out.set(id, m);
    }
    return out;
  }

  async create(input: { phone: string; firstName?: string }, at: number): Promise<Member> {
    if (!isE164(input.phone)) throw new MemberError(400, "not an E.164 number");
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
      points: 0,
      hasPin: false,
      blocked: false,
    };
    this.byId.set(member.id, member);
    this.byPhone.set(input.phone, member);
    await this.save();
    return member;
  }

  async update(id: string, patch: MemberEdit): Promise<Member | undefined> {
    const m = this.byId.get(id);
    if (!m) return undefined;
    if (Object.keys(patch).some((k) => k !== "firstName")) throw new MemberError(409, BOX_ONLY_MESSAGE);
    if (patch.firstName !== undefined) {
      const name = cleanFirstName(patch.firstName);
      if (!name.ok) throw new MemberError(400, name.error);
      m.firstName = name.value;
    }
    await this.save();
    return m;
  }

  async award(): Promise<Member> {
    throw new MemberError(409, BOX_ONLY_MESSAGE);
  }

  async recordVisit(id: string, at: number): Promise<Member> {
    const m = this.byId.get(id);
    if (!m) throw new MemberError(404, "no such member");
    m.visitCount += 1;
    m.lastSeen = iso(at);
    await this.save();
    return m;
  }

  async checkPin(): Promise<boolean> {
    return false;
  }

  async setPin(): Promise<void> {
    throw new MemberError(503, "PINs are kept by the box");
  }

  async clearPin(): Promise<void> {
    throw new MemberError(503, "PINs are kept by the box");
  }

  async linkUrl(): Promise<undefined> {
    return undefined;
  }

  async search(query: MemberQuery, limit: number): Promise<{ total: number; members: Member[] }> {
    const digits = (query.digits ?? "").replace(/\D/g, "");
    const name = (query.name ?? "").trim().toLocaleLowerCase();
    let found = [...this.byId.values()];
    if (digits) found = found.filter((m) => m.phone!.endsWith(digits));
    if (name) found = found.filter((m) => m.firstName.toLocaleLowerCase().includes(name));
    found.sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
    return { total: found.length, members: found.slice(0, limit) };
  }

  async remove(id: string): Promise<boolean> {
    const m = this.byId.get(id);
    if (!m) return false;
    this.byId.delete(id);
    this.byPhone.delete(m.phone!);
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

function fromView(v: MemberView): Member {
  return {
    id: v.id,
    ...(v.phone ? { phone: v.phone } : {}),
    ...(v.email ? { email: v.email } : {}),
    firstName: v.firstName ?? "",
    ...(v.nickname ? { nickname: v.nickname } : {}),
    ...(v.handle ? { handle: v.handle } : {}),
    firstSeen: v.firstSeen,
    lastSeen: v.lastSeen,
    visitCount: v.visitCount,
    consent: consentFromStored(v.consent),
    points: v.points ?? 0,
    hasPin: v.hasPin === true,
    blocked: Boolean(v.blocked),
    ...(v.note ? { note: v.note } : {}),
    ...(v.tags?.length ? { tags: [...v.tags] } : {}),
    ...(v.birthday ? { birthday: { month: v.birthday.month, day: v.birthday.day } } : {}),
    ...(v.ageChecked?.at ? { ageCheckedAt: v.ageChecked.at } : {}),
    ...(v.blocked?.reason ? { blockedReason: v.blocked.reason } : {}),
    ...(v.pointsLog?.length ? { pointsLog: v.pointsLog.map((e) => ({ at: e.at, delta: e.delta, ...(e.note ? { note: e.note } : {}), by: e.by })) } : {}),
  };
}

/** Staff's edit in the box's words. Blocking carries its reason; a new reason alone keeps them blocked. */
function toPatch(e: MemberEdit): MemberPatch {
  const p: MemberPatch = {};
  if (e.firstName !== undefined) p.firstName = e.firstName;
  if (e.nickname !== undefined) p.nickname = e.nickname;
  if (e.note !== undefined) p.note = e.note;
  if (e.tags !== undefined) p.tags = e.tags;
  if (e.birthday !== undefined) p.birthday = e.birthday;
  if (e.ageChecked !== undefined) p.ageChecked = e.ageChecked;
  if (e.blocked === false) p.blocked = false;
  else if (e.blocked === true || e.blockedReason !== undefined) p.blocked = e.blockedReason ? { reason: e.blockedReason } : true;
  return p;
}

/**
 * Members in the box's core (bg.members). The box's clock stamps visits, and it checks PINs.
 * recordVisit's `at` (SDK 0.23.0, for replaying check-ins taken while the box was away) isn't
 * used: without the box the kiosk can't look a number up or check a PIN, and the app won't keep
 * numbers on disk to do it later, so there is nothing to replay.
 */
export class CoreMemberStore implements MemberStore {
  constructor(private readonly api: MembersApi) {}

  async where(): Promise<"box"> {
    return "box";
  }

  async findByPhone(phone: string): Promise<Member | undefined> {
    const v = await this.api.find({ phone });
    return v && fromView(v);
  }

  async get(id: string): Promise<Member | undefined> {
    const v = await this.api.get(id);
    return v && fromView(v);
  }

  async getMany(ids: readonly string[]): Promise<Map<string, Member>> {
    const want = [...new Set(ids)];
    const out = new Map<string, Member>();
    try {
      for (let i = 0; i < want.length; i += MAX_MANY) {
        for (const v of await this.api.getMany(want.slice(i, i + MAX_MANY))) out.set(v.id, fromView(v));
      }
      return out;
    } catch (err) {
      // A box before 0.34.0 has no "several at once" (404): ask the way 0.2.0 did.
      if (!(err instanceof MemberError && err.status === 404)) throw err;
    }
    out.clear();
    if (want.length <= 6) {
      for (const v of await Promise.all(want.map((id) => this.api.get(id)))) if (v) out.set(v.id, fromView(v));
    } else {
      const wanted = new Set(want);
      for (const v of await this.api.list()) if (wanted.has(v.id)) out.set(v.id, fromView(v));
    }
    return out;
  }

  async create(input: { phone: string; firstName?: string }): Promise<Member> {
    return fromView((await this.api.create(input)).member);
  }

  async update(id: string, patch: MemberEdit): Promise<Member | undefined> {
    // A new reason for someone who isn't blocked doesn't block them.
    if (patch.blocked === undefined && patch.blockedReason !== undefined) {
      const now = await this.api.get(id);
      if (!now) return undefined;
      if (!now.blocked) patch = { ...patch, blockedReason: undefined };
    }
    try {
      return fromView(await this.api.update(id, toPatch(patch)));
    } catch (err) {
      if (err instanceof MemberError && err.status === 404) return undefined;
      throw err;
    }
  }

  async award(id: string, points: number, note?: string): Promise<Member> {
    return fromView(await this.api.award(id, points, note || undefined));
  }

  async recordVisit(id: string, _at: number, opts: { pin?: string } = {}): Promise<Member> {
    return fromView((await this.api.recordVisit(id, opts.pin ? { pin: opts.pin } : {})).member);
  }

  checkPin(id: string, pin: string): Promise<boolean> {
    return this.api.checkPin(id, pin);
  }

  setPin(id: string, pin: string): Promise<void> {
    return this.api.setPin(id, pin);
  }

  clearPin(id: string): Promise<void> {
    return this.api.clearPin(id, { override: true });
  }

  async linkUrl(id: string, next?: string): Promise<string | undefined> {
    return (await this.api.linkUrl(id, next ? { next } : undefined)).url;
  }

  async search(query: MemberQuery, limit: number): Promise<{ total: number; members: Member[] }> {
    const r = await this.api.search(query, limit);
    return { total: r.total, members: r.members.map(fromView) };
  }

  async remove(id: string): Promise<boolean> {
    try {
      return await this.api.remove(id);
    } catch (err) {
      if (err instanceof MemberError && err.status === 404) return false;
      throw err;
    }
  }

  async list(): Promise<Member[]> {
    return (await this.api.list()).map(fromView).sort((a, b) => a.firstSeen.localeCompare(b.firstSeen));
  }

  count(): Promise<number> {
    return this.api.count();
  }
}

/** How long the box's answer to "may this app manage members" is believed. */
const ACCESS_TTL_MS = 20_000;
/** A box that didn't answer is asked again much sooner. */
const UNREACHABLE_TTL_MS = 3_000;
export const BOX_UNREACHABLE_MESSAGE = "The box isn't answering, so its members can't be reached right now. Check-in keeps trying; there's no setting to change.";
/** For the staff page while the app still keeps its own members. */
export const BOX_UNREACHABLE_LOCAL_MESSAGE =
  "The box isn't answering, so Check-in can't tell whether it may use the box's members. It's using its own for now and keeps trying; there's no setting to change.";
export const BOX_OFF_MESSAGE = "The venue has turned off member access for Check-in. Turn it back on in the box admin under Settings → Members.";

/**
 * The store the app uses: the box's members when the venue allows it, this app's own file
 * otherwise. The first time the box says yes, the local members move there (once; their ids
 * are kept where the box can, and `onMoved` hears about the ones that changed).
 *
 * After that move there is no going back to the file: if the venue later turns access off,
 * every call throws MemberError 503 until it's turned on again. Falling back would let
 * someone check in without the PIN the box holds, and split the members in two.
 */
export class VenueMemberStore implements MemberStore {
  private readonly core: CoreMemberStore;
  private manage = false;
  /** The box didn't answer the last time it was asked (SDK 0.23.0 tells this from "not allowed"). */
  private unreachable = false;
  private checkedAt = 0;
  private moved = false;
  private moving: Promise<void> | undefined;

  constructor(
    private readonly o: {
      local: JsonMemberStore;
      api: MembersApi;
      connected: boolean;
      json: JsonStore;
      onMoved?: (ids: ReadonlyMap<string, string>) => Promise<void>;
    },
  ) {
    this.core = new CoreMemberStore(o.api);
  }

  async init(): Promise<void> {
    const raw = (await this.o.json.read(MOVED_FILE)) as { movedAt?: unknown } | null | undefined;
    this.moved = typeof raw?.movedAt === "string";
    if (this.o.connected) await this.pick().catch(() => undefined);
  }

  /** Asks the box again on the next call (tests; after staff change the setting). */
  refresh(): void {
    this.checkedAt = 0;
  }

  /** Why members can't be reached, for the staff page; null when they can. */
  async problem(): Promise<string | null> {
    try {
      await this.pick();
      return this.unreachable ? BOX_UNREACHABLE_LOCAL_MESSAGE : null;
    } catch (err) {
      return err instanceof MemberError ? err.message : "The box's members can't be reached right now.";
    }
  }

  private async pick(): Promise<MemberStore> {
    if (!this.o.connected) return this.o.local;
    if (Date.now() - this.checkedAt > (this.unreachable ? UNREACHABLE_TTL_MS : ACCESS_TTL_MS)) {
      const a = await this.o.api.access();
      this.manage = a.manage;
      this.unreachable = a.box === "unreachable";
      this.checkedAt = Date.now();
    }
    if (!this.manage) {
      // Once the members are the box's, a silent box is no reason to use the file either.
      if (this.moved) throw new MemberError(503, this.unreachable ? BOX_UNREACHABLE_MESSAGE : BOX_OFF_MESSAGE);
      return this.o.local;
    }
    if (!this.moved || this.o.local.size > 0) {
      this.moving ??= this.move().finally(() => (this.moving = undefined));
      await this.moving;
    }
    return this.core;
  }

  private async move(): Promise<void> {
    const mine = await this.o.local.list();
    if (mine.length) {
      const r = await this.o.api.import(mine);
      // Check every one arrived before forgetting any, and learn the ids the box gave them.
      const theirs = new Map<string, string>();
      for (const v of await this.o.api.list()) if (v.phone) theirs.set(v.phone, v.id);
      const ids = new Map<string, string>();
      for (const m of mine) {
        const id = theirs.get(m.phone!);
        if (!id) throw new MemberError(503, "Moving the members to the box didn't finish. It will be tried again.");
        if (id !== m.id) ids.set(m.id, id);
      }
      if (ids.size) await this.o.onMoved?.(ids);
      await this.o.local.clear();
      log.info("members", "members moved to the box", { added: r.added, merged: r.merged, skipped: r.skipped });
    }
    if (!this.moved) {
      await this.o.json.write(MOVED_FILE, { movedAt: new Date().toISOString() });
      this.moved = true;
    }
  }

  async where(): Promise<"box" | "local"> {
    return (await this.pick()).where();
  }
  async findByPhone(phone: string) {
    return (await this.pick()).findByPhone(phone);
  }
  async get(id: string) {
    return (await this.pick()).get(id);
  }
  async getMany(ids: readonly string[]) {
    return (await this.pick()).getMany(ids);
  }
  async create(input: { phone: string; firstName?: string }, at: number) {
    return (await this.pick()).create(input, at);
  }
  async update(id: string, patch: MemberEdit) {
    return (await this.pick()).update(id, patch);
  }
  async award(id: string, points: number, note?: string) {
    return (await this.pick()).award(id, points, note);
  }
  async recordVisit(id: string, at: number, opts?: { pin?: string }) {
    return (await this.pick()).recordVisit(id, at, opts);
  }
  async checkPin(id: string, pin: string) {
    return (await this.pick()).checkPin(id, pin);
  }
  async setPin(id: string, pin: string) {
    return (await this.pick()).setPin(id, pin);
  }
  async clearPin(id: string) {
    return (await this.pick()).clearPin(id);
  }
  async linkUrl(id: string, next?: string) {
    return (await this.pick()).linkUrl(id, next);
  }
  async search(query: MemberQuery, limit: number) {
    return (await this.pick()).search(query, limit);
  }
  async remove(id: string) {
    return (await this.pick()).remove(id);
  }
  async list() {
    return (await this.pick()).list();
  }
  async count() {
    return (await this.pick()).count();
  }
}
