// The counter screen: staff's live view of check-ins, and one member's record to change.
// What it hears carries member ids only; edits need staff and go to the box's members.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { CheckInResponse, KioskState, LiveFeed, StaffMemberDetail } from "@checkin/shared";
import { fakeCore, json, startApp, TOKEN, type FakeCore, type Screen, type TestApp } from "./helpers.js";

type Ok = Extract<CheckInResponse, { ok: true }>;
const STAFF = { "x-bargames-via": "1", "x-bargames-staff": "1" };
const BOX_SCREEN = { "x-bargames-via": "1", "x-bargames-screen": "local:HDMI-A-1", "x-bargames-screen-name": "Front%20door", "x-bargames-screen-touch": "1" };
const SAM = "8285550142";

describe("the counter screen on a box", () => {
  let core: FakeCore;
  let t: TestApp;
  let staff: string;
  let kiosk: Screen;
  const live = (run: string, after: number) => json<LiveFeed>(t.get(`/api/admin/live?run=${run}&after=${after}`, staff));
  const detail = (id: string) => json<StaffMemberDetail>(t.get(`/api/admin/members/${id}`, staff));
  const edit = (id: string, body: unknown) => t.send("PATCH", `/api/admin/members/${id}`, body, staff);
  const idOf = async () => (await json<{ members: { id: string }[] }>(t.get(`/api/admin/members?q=0142`, staff))).members[0].id;

  before(async () => {
    core = await fakeCore({ members: true });
    t = await startApp({ coreUrl: core.url, token: TOKEN, liveWaitMs: 1500 });
    staff = (await json<{ token: string }>(t.send("POST", "/api/admin/trusted", null, undefined, STAFF))).token;
    kiosk = t.screen();
    kiosk.headers = BOX_SCREEN;
  });
  after(async () => {
    await t.stop();
    await core.close();
  });

  test("only staff hear it or change anyone", async () => {
    assert.equal((await t.get("/api/admin/live?run=x&after=0")).status, 401);
    assert.equal((await t.get("/api/admin/members/0123456789abcdef")).status, 401);
    assert.equal((await t.send("PATCH", "/api/admin/members/0123456789abcdef", { note: "x" })).status, 401);
    assert.equal((await t.send("POST", "/api/admin/members/0123456789abcdef/points", { points: 5 })).status, 401);
    // A kiosk isn't staff.
    assert.equal((await kiosk.get("/api/admin/live?run=x&after=0", BOX_SCREEN)).status, 401);
  });

  test("a check-in reaches a waiting counter screen at once, with no number in it", async () => {
    const start = await live("", -1);
    assert.deepEqual(start.events, []);
    const waiting = live(start.run, start.seq);
    const began = Date.now();
    await new Promise((r) => setTimeout(r, 100));
    const r = await json<Ok>(kiosk.checkIn(SAM));
    const got = await waiting;
    assert.ok(Date.now() - began < 1400, "answered when the check-in happened, not at the timeout");
    assert.equal(got.events.length, 1);
    const e = got.events[0];
    assert.equal(e.kind, "checkin");
    assert.equal(e.result, "welcome");
    assert.equal(e.visit, 1);
    assert.equal(e.firstVisit, true);
    assert.equal(e.station, "Front door");
    assert.match(e.memberId, /^[a-f0-9]{16}$/);
    assert.ok(!JSON.stringify(got).includes("555"), "no number in the feed");

    // The name typed at the kiosk says "updated"; the kiosk itself isn't told the member's id.
    const next = live(got.run, got.seq);
    const named = await kiosk.post("/api/kiosk/name", { token: r.token, firstName: "Sam" }, BOX_SCREEN);
    assert.deepEqual(await named.json(), { ok: true, firstName: "Sam" });
    const upd = await next;
    assert.deepEqual(upd.events.map((x) => [x.kind, x.memberId]), [["updated", e.memberId]]);

    // The same number again: "already", the same visit.
    const again = live(upd.run, upd.seq);
    await kiosk.checkIn(SAM);
    const a = (await again).events[0];
    assert.deepEqual([a.kind, a.result, a.visit], ["checkin", "already", 1]);
  });

  test("with nothing new it answers empty after the wait; an old run or a bad number starts over", async () => {
    const start = await live("", -1);
    const began = Date.now();
    const quiet = await live(start.run, start.seq);
    assert.ok(Date.now() - began >= 1400);
    assert.deepEqual(quiet.events, []);
    assert.equal(quiet.seq, start.seq);
    for (const [run, after] of [["oldrun", 0], [start.run, start.seq + 5], [start.run, -3]] as const) {
      const r = await live(run, after);
      assert.deepEqual([r.run, r.seq, r.events], [start.run, start.seq, []]);
    }
  });

  test("a member's record: visits, masked contact, everything staff may change", async () => {
    const id = await idOf();
    const d = await detail(id);
    assert.equal(d.firstName, "Sam");
    assert.equal(d.contactMasked, "(•••) •••-0142");
    assert.equal(d.visitCount, 1);
    assert.equal(d.editable, "all");
    assert.equal(d.recentVisits.length, 1);
    assert.deepEqual([d.note, d.tags, d.birthday, d.ageCheckedAt, d.blocked], ["", [], null, null, false]);
    assert.ok(!JSON.stringify(d).includes("555"));
    assert.equal((await t.get("/api/admin/members/0123456789abcdef", staff)).status, 404);
    assert.equal((await t.get("/api/admin/members/not-an-id", staff)).status, 404);
  });

  test("staff change the name, nickname, note, tags, birthday and ID check; the box keeps them", async () => {
    const id = await idOf();
    const start = await live("", -1);
    const r = await edit(id, { firstName: "Samuel", nickname: "  Big   Sam ", note: "Tips well.\nLikes trivia.", tags: ["VIP", "regular", "vip"], birthday: { month: 2, day: 29 }, ageChecked: true });
    const d = await json<StaffMemberDetail>(r);
    assert.equal(r.status, 200);
    // A note is one line, as the box keeps it.
    assert.deepEqual([d.firstName, d.nickname, d.note, d.tags, d.birthday], ["Samuel", "Big Sam", "Tips well. Likes trivia.", ["vip", "regular"], { month: 2, day: 29 }]);
    assert.ok(d.ageCheckedAt);
    const kept = core.book.get(id)!;
    assert.deepEqual([kept.firstName, kept.nickname, kept.note, kept.tags], ["Samuel", "Big Sam", "Tips well. Likes trivia.", ["vip", "regular"]]);
    // Other staff screens hear about it.
    assert.deepEqual((await live(start.run, start.seq)).events.map((e) => [e.kind, e.memberId]), [["updated", id]]);
    // Clearing.
    const cleared = await json<StaffMemberDetail>(edit(id, { nickname: "", note: "", tags: [], birthday: null }));
    assert.deepEqual([cleared.nickname, cleared.note, cleared.tags, cleared.birthday], [undefined, "", [], null]);
  });

  test("edits are checked", async () => {
    const id = await idOf();
    for (const bad of [
      {},
      { firstName: "R2D2" },
      { nickname: "x".repeat(25) },
      { note: "x".repeat(501) },
      { tags: Array.from({ length: 13 }, (_, i) => `t${i}`) },
      { tags: ["<b>"] },
      { birthday: { month: 2, day: 30 } },
      { birthday: { month: 13, day: 1 } },
      { ageChecked: "yes" },
      { blocked: 1 },
    ]) {
      const r = await edit(id, bad);
      assert.equal(r.status, 400, JSON.stringify(bad));
    }
    assert.equal((await edit("0123456789abcdef", { note: "x" })).status, 404);
  });

  test("blocking with a reason stops check-ins; unblocking lets them back", async () => {
    const id = await idOf();
    const d = await json<StaffMemberDetail>(edit(id, { blocked: true, blockedReason: "Asked to leave" }));
    assert.deepEqual([d.blocked, d.blockedReason], [true, "Asked to leave"]);
    t.clock.now += 5 * 3600_000;
    const r = await kiosk.checkIn(SAM);
    assert.equal(r.status, 403);
    // A new reason alone keeps them blocked; for someone not blocked it does nothing.
    const re = await json<StaffMemberDetail>(edit(id, { blockedReason: "Fight" }));
    assert.deepEqual([re.blocked, re.blockedReason], [true, "Fight"]);
    const un = await json<StaffMemberDetail>(edit(id, { blocked: false }));
    assert.deepEqual([un.blocked, un.blockedReason], [false, ""]);
    assert.equal((await edit(id, { blockedReason: "Nothing" })).status, 200);
    assert.equal((await detail(id)).blocked, false);
    assert.equal((await kiosk.checkIn(SAM)).status, 200);
  });

  test("points: added and taken with a note, never below zero, logged newest first", async () => {
    const id = await idOf();
    const pts = (body: unknown) => t.send("POST", `/api/admin/members/${id}/points`, body, staff);
    const a = await json<StaffMemberDetail>(pts({ points: 10, note: "Trivia win" }));
    assert.equal(a.points, 10);
    const b = await json<StaffMemberDetail>(pts({ points: -4 }));
    assert.equal(b.points, 6);
    assert.deepEqual(b.pointsLog.map((e) => [e.delta, e.note ?? ""]), [[-4, ""], [10, "Trivia win"]]);
    const tooMany = await pts({ points: -7 });
    assert.equal(tooMany.status, 409);
    assert.match((await json<{ error: string }>(tooMany)).error, /don't have that many/);
    for (const bad of [{ points: 0 }, { points: 1.5 }, { points: 10001 }, { points: "5" + "0".repeat(5) }, { points: 2, note: "x".repeat(81) }]) {
      assert.equal((await pts(bad)).status, 400, JSON.stringify(bad));
    }
  });

  test("clearing a PIN and deleting are heard too", async () => {
    const id = await idOf();
    const start = await live("", -1);
    assert.equal((await t.send("DELETE", `/api/admin/members/${id}/pin`, null, staff)).status, 200);
    assert.equal((await t.send("DELETE", `/api/admin/members/${id}`, null, staff)).status, 200);
    assert.deepEqual((await live(start.run, start.seq)).events.map((e) => e.kind), ["updated", "removed"]);
  });
});

describe("the counter screen standalone (the app keeps its own members)", () => {
  let t: TestApp;
  let staff: string;
  before(async () => {
    t = await startApp({ liveWaitMs: 200 });
    staff = await t.login();
    const k = await t.kiosk();
    await k.checkIn(SAM);
  });
  after(() => t.stop());

  test("only the first name can change; the rest says it's the box's", async () => {
    const id = (await json<{ members: { id: string }[] }>(t.get(`/api/admin/members?q=0142`, staff))).members[0].id;
    const d = await json<StaffMemberDetail>(t.get(`/api/admin/members/${id}`, staff));
    assert.equal(d.editable, "name");
    const ok = await t.send("PATCH", `/api/admin/members/${id}`, { firstName: "Sam" }, staff);
    assert.equal((await json<StaffMemberDetail>(ok)).firstName, "Sam");
    for (const body of [{ note: "x" }, { firstName: "Sam", tags: ["vip"] }]) {
      const r = await t.send("PATCH", `/api/admin/members/${id}`, body, staff);
      assert.equal(r.status, 409);
      assert.match((await json<{ error: string }>(r)).error, /Settings → Members/);
    }
    assert.equal((await t.send("POST", `/api/admin/members/${id}/points`, { points: 5 }, staff)).status, 409);
  });
});

// SDK 0.27.0: a box screen staff gave the "counter" view gets the counter's routes with no
// password, and nothing else of the staff's. The box signs the view; only its gateway's word
// counts.
describe("a box screen showing the counter view", () => {
  let core: FakeCore;
  let t: TestApp;
  let staff: string;
  const COUNTER_SCREEN = { ...BOX_SCREEN, "x-bargames-screen-name": "Bar%20tablet", "x-bargames-screen-view": "counter" };
  const as = (headers: Record<string, string>) => {
    const s = t.screen();
    s.headers = headers;
    return s;
  };
  const me = async (headers: Record<string, string>, token?: string) => (await json<{ access: string | null }>(t.get("/api/counter/me", token, headers))).access;
  let id = "";

  before(async () => {
    core = await fakeCore({ members: true });
    t = await startApp({ coreUrl: core.url, token: TOKEN, liveWaitMs: 300 });
    staff = (await json<{ token: string }>(t.send("POST", "/api/admin/trusted", null, undefined, STAFF))).token;
    await as(BOX_SCREEN).checkIn(SAM);
    id = (await json<{ members: { id: string }[] }>(t.get(`/api/admin/members?q=0142`, staff))).members[0].id;
  });
  after(async () => {
    await t.stop();
    await core.close();
  });

  test("who is the counter: staff, the counter screen; not a kiosk screen, another view, spoofed headers or nobody", async () => {
    assert.equal(await me(COUNTER_SCREEN), "screen");
    assert.equal(await me({}, staff), "staff");
    assert.equal(await me(BOX_SCREEN), null);
    assert.equal(await me({ ...COUNTER_SCREEN, "x-bargames-screen-view": "menu" }), null);
    const { "x-bargames-via": _via, ...spoofed } = COUNTER_SCREEN;
    assert.equal(await me(spoofed), null);
    assert.equal(await me({}), null);
    assert.equal(await me({}, "not-a-session"), null);
    // Off a box the same headers mean nothing.
    const alone = await startApp();
    try {
      assert.equal((await json<{ access: string | null }>(alone.get("/api/counter/me", undefined, COUNTER_SCREEN))).access, null);
      assert.equal((await alone.get("/api/counter/today", undefined, COUNTER_SCREEN)).status, 401);
    } finally {
      await alone.stop();
    }
  });

  test("the counter screen sees and changes members with no password", async () => {
    const s = as(COUNTER_SCREEN);
    assert.equal((await s.get("/api/counter/today", COUNTER_SCREEN)).status, 200);
    assert.equal((await s.get("/api/counter/members?q=0142", COUNTER_SCREEN)).status, 200);
    const d = await json<StaffMemberDetail>(s.get(`/api/counter/members/${id}`, COUNTER_SCREEN));
    assert.equal(d.contactMasked, "(•••) •••-0142");
    const r = await fetch(`${t.url}/api/counter/members/${id}`, { method: "PATCH", headers: { "content-type": "application/json", ...COUNTER_SCREEN }, body: JSON.stringify({ note: "Regular at trivia" }) });
    assert.equal(r.status, 200);
    assert.equal(core.book.get(id)!.note, "Regular at trivia");
    const p = await s.post(`/api/counter/members/${id}/points`, { points: 3 }, COUNTER_SCREEN);
    assert.equal((await json<StaffMemberDetail>(p)).points, 3);
    // The live feed, and a check-in reaching it.
    const start = await json<LiveFeed>(s.get("/api/counter/live?run=&after=-1", COUNTER_SCREEN));
    const waiting = json<LiveFeed>(s.get(`/api/counter/live?run=${start.run}&after=${start.seq}`, COUNTER_SCREEN));
    t.clock.now += 5 * 3600_000;
    await as(BOX_SCREEN).checkIn(SAM);
    assert.deepEqual((await waiting).events.map((e) => e.kind), ["checkin"]);
    const cleared = await fetch(`${t.url}/api/counter/members/${id}/pin`, { method: "DELETE", headers: COUNTER_SCREEN });
    assert.equal(cleared.status, 200);
  });

  test("nothing else of the staff's: no full number, export, settings, kiosks, media or deleting", async () => {
    const h = COUNTER_SCREEN;
    for (const [method, path, body] of [
      ["POST", `/api/admin/members/${id}/reveal`, {}],
      ["POST", "/api/admin/export", { confirm: "export" }],
      ["GET", "/api/admin/state", undefined],
      ["PUT", "/api/admin/settings", { phoneCheckIn: true }],
      ["GET", "/api/admin/kiosks", undefined],
      ["POST", "/api/admin/kiosks", { name: "Sneaky" }],
      ["GET", "/api/admin/media", undefined],
      ["DELETE", `/api/admin/members/${id}`, undefined],
      ["GET", "/api/admin/today", undefined],
      ["POST", `/api/counter/members/${id}/reveal`, {}],
      ["DELETE", `/api/counter/members/${id}`, undefined],
      ["POST", "/api/counter/export", { confirm: "export" }],
    ] as const) {
      const r = await fetch(t.url + path, { method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...h }, body: body ? JSON.stringify(body) : undefined });
      assert.ok(r.status === 401 || r.status === 404, `${method} ${path}: ${r.status}`);
    }
    assert.ok(core.book.get(id), "still there");
  });

  test("a counter screen isn't a kiosk, even on the kiosk page", async () => {
    const s = as(COUNTER_SCREEN);
    assert.equal((await json<KioskState>(s.get("/api/kiosk/me", COUNTER_SCREEN))).kiosk, null);
    t.clock.now += 5 * 3600_000;
    assert.equal((await s.checkIn(SAM)).status, 403);
  });

  test("staff signed in use the same routes", async () => {
    assert.equal((await t.get("/api/counter/today", staff)).status, 200);
    assert.equal((await t.get(`/api/counter/members/${id}`, staff)).status, 200);
  });
});
