// Members in the box's core (SDK 0.22.0, 0.23.0): the box's screens as kiosks, PINs, phone links,
// blocked members, the one-time move of the members this app kept itself, and what happens
// when the venue hasn't allowed (or stops allowing) the app to manage members.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { hashPin } from "@bargames/sdk";
import type { AdminState, CheckInResponse, KioskState, MemberSearch, RevealedContact, Today } from "@checkin/shared";
import { fakeCore, HOUR, json, startApp, TOKEN, type FakeCore, type Screen, type TestApp } from "./helpers.js";

type Ok = Extract<CheckInResponse, { ok: true }>;
type No = Extract<CheckInResponse, { ok: false }>;
const SAM = "8285550142";
const STAFF = { "x-bargames-via": "1", "x-bargames-staff": "1" };
/** What the box's gateway adds for a screen plugged into the box. */
const BOX_SCREEN = { "x-bargames-via": "1", "x-bargames-screen": "local:HDMI-A-1", "x-bargames-screen-name": "Front%20door", "x-bargames-screen-touch": "1" };

function boxScreen(t: TestApp): Screen {
  const s = t.screen();
  s.headers = BOX_SCREEN;
  return s;
}
const staffToken = async (t: TestApp) => (await json<{ token: string }>(t.send("POST", "/api/admin/trusted", null, undefined, STAFF))).token;

describe("a screen plugged into the box", () => {
  let core: FakeCore;
  let t: TestApp;
  before(async () => {
    core = await fakeCore({ members: true, country: "GB" });
    t = await startApp({ coreUrl: core.url, token: TOKEN });
  });
  after(async () => {
    await t.stop();
    await core.close();
  });

  test("is a kiosk with nothing to set up, and gets no cookie of ours", async () => {
    const s = boxScreen(t);
    const me = await json<KioskState>(s.get("/api/kiosk/me?renew=1", BOX_SCREEN));
    assert.deepEqual(me.kiosk, { name: "Front door", boxScreen: true });
    assert.deepEqual(s.lastSetCookie, []);
    assert.equal((await s.checkIn("07400123456")).status, 200);
  });

  test("the same headers without the gateway's word, or standalone, make nobody a kiosk", async () => {
    const { "x-bargames-via": _via, ...spoofed } = BOX_SCREEN;
    assert.equal((await t.screen().post("/api/kiosk/checkin", { number: SAM }, spoofed)).status, 403);
    const alone = await startApp();
    try {
      assert.equal((await alone.screen().post("/api/kiosk/checkin", { number: SAM }, BOX_SCREEN)).status, 403);
    } finally {
      await alone.stop();
    }
  });

  test("the country is the venue's until staff choose one", async () => {
    const token = await staffToken(t);
    const s = await json<AdminState>(t.get("/api/admin/state", token));
    assert.deepEqual([s.settings.country, s.countryFromVenue], ["GB", true]);
    // Saving another setting doesn't pin the country.
    await t.send("PUT", "/api/admin/settings", { repeatWindowHours: 5, country: "GB" }, token);
    assert.equal((await json<AdminState>(t.get("/api/admin/state", token))).countryFromVenue, true);
    await t.send("PUT", "/api/admin/settings", { country: "US" }, token);
    const chosen = await json<AdminState>(t.get("/api/admin/state", token));
    assert.deepEqual([chosen.settings.country, chosen.countryFromVenue], ["US", false]);
    assert.equal((await json<KioskState>(t.get("/api/kiosk/me"))).country, "US");
    // Choosing the venue's own again follows the venue.
    await t.send("PUT", "/api/admin/settings", { country: "GB" }, token);
    assert.equal((await json<AdminState>(t.get("/api/admin/state", token))).countryFromVenue, true);
  });
});

describe("members kept by the box", () => {
  let core: FakeCore;
  let t: TestApp;
  let kiosk: Screen;
  let token: string;
  before(async () => {
    core = await fakeCore({ members: true, now: () => t.clock.now });
    t = await startApp({ coreUrl: core.url, token: TOKEN });
    kiosk = boxScreen(t);
    token = await staffToken(t);
  });
  after(async () => {
    await t.stop();
    await core.close();
  });

  test("a check-in makes the member in the box, not in this app's file", async () => {
    const r = await json<Ok>(kiosk.checkIn(SAM));
    assert.deepEqual({ ...r, token: "" }, { ok: true, result: "welcome", firstVisit: true, visit: 1, firstName: "", token: "", askName: true, canSetPin: true, canLinkPhone: true });
    await kiosk.post("/api/kiosk/name", { token: r.token, firstName: "Sam" }, BOX_SCREEN);
    const m = core.book.findByPhone("+18285550142");
    assert.deepEqual([m?.firstName, m?.visitCount], ["Sam", 1]);
    assert.equal(existsSync(path.join(t.dataDir, "members.json")), false);
    const s = await json<AdminState>(t.get("/api/admin/state", token));
    assert.deepEqual([s.members, s.membersProblem, s.counts.members], ["box", null, 1]);

    // The phone link for the QR, and only for the kiosk that made the check-in.
    const link = await json<{ ok: boolean; url: string }>(kiosk.post("/api/kiosk/link", { token: r.token }, BOX_SCREEN));
    assert.match(link.url, /^https:\/\/play\.testbar\.example\/__bargames\/member\?t=/);
    const { invite } = await json<{ invite: { code: string } }>(t.send("POST", "/api/admin/kiosks", { name: "iPad" }, token));
    const other = t.screen();
    assert.equal((await other.post("/api/kiosk/claim", { code: invite.code })).status, 200);
    assert.equal((await other.post("/api/kiosk/link", { token: r.token })).status, 410);

    // A first PIN. A bad one is refused, a second one too.
    assert.equal((await kiosk.post("/api/kiosk/pin", { token: r.token, pin: "12" }, BOX_SCREEN)).status, 400);
    assert.equal((await kiosk.post("/api/kiosk/pin", { token: r.token, pin: "2468" }, BOX_SCREEN)).status, 200);
    assert.equal((await kiosk.post("/api/kiosk/pin", { token: r.token, pin: "1111" }, BOX_SCREEN)).status, 409);
    assert.ok(core.book.findByPhone("+18285550142")?.pin);
    // Done: the token stops working.
    await kiosk.post("/api/kiosk/done", { token: r.token }, BOX_SCREEN);
    assert.equal((await kiosk.post("/api/kiosk/link", { token: r.token }, BOX_SCREEN)).status, 410);
  });

  test("a member with a PIN needs it, even to hear they're already checked in", async () => {
    const asked = await kiosk.checkIn(SAM);
    assert.equal(asked.status, 401);
    const body = await json<No>(asked);
    assert.equal(body.code, "pin-needed");
    assert.doesNotMatch(JSON.stringify(body), /Sam/);
    const wrong = await kiosk.checkIn(SAM, "0000");
    assert.deepEqual([wrong.status, (await json<No>(wrong)).code], [403, "pin-wrong"]);
    const ok = await json<Ok>(kiosk.checkIn(SAM, "2468"));
    assert.deepEqual([ok.result, ok.visit, ok.firstName, ok.canSetPin], ["already", 1, "Sam", false]);
  });

  test("the right PIN checks them in; five wrong ones lock it, and staff can clear it", async () => {
    t.clock.now += 5 * HOUR;
    assert.equal((await kiosk.checkIn(SAM)).status, 401);
    const ok = await json<Ok>(kiosk.checkIn(SAM, "2468"));
    assert.deepEqual([ok.result, ok.visit], ["welcome", 2]);

    t.clock.now += 5 * HOUR;
    for (let i = 0; i < 5; i++) assert.equal((await kiosk.checkIn(SAM, "9999")).status, 403);
    const locked = await kiosk.checkIn(SAM, "2468");
    assert.deepEqual([locked.status, (await json<No>(locked)).code], [429, "pin-locked"]);
    assert.equal(core.book.findByPhone("+18285550142")?.visitCount, 2);

    const [sam] = (await json<MemberSearch>(t.get("/api/admin/members?q=0142", token))).members;
    assert.equal(sam.hasPin, true);
    assert.equal((await t.send("DELETE", `/api/admin/members/${sam.id}/pin`, null)).status, 401);
    assert.equal((await t.send("DELETE", `/api/admin/members/${sam.id}/pin`, null, token)).status, 200);
    const after = await json<Ok>(kiosk.checkIn(SAM));
    assert.deepEqual([after.result, after.visit, after.canSetPin], ["welcome", 3, true]);
  });

  test("a blocked member is sent to staff, with no reason and no visit", async () => {
    const m = core.book.create({ phone: "+18285550150", firstName: "Max" }, t.clock.now);
    core.book.update(m.id, { blocked: { reason: "Banned for fighting" } });
    const r = await kiosk.checkIn("8285550150");
    const text = await r.text();
    assert.deepEqual([r.status, (JSON.parse(text) as No).code], [403, "blocked"]);
    assert.doesNotMatch(text, /Max|fight|banned/i);
    assert.equal(core.book.get(m.id)?.visitCount, 0);
  });

  test("staff see a member with only an email, masked until they ask", async () => {
    const riley = core.book.create({ email: "riley@example.com", firstName: "Riley", nickname: "Rye" }, t.clock.now);
    const list = await t.get("/api/admin/members?q=riley", token);
    const text = await list.text();
    assert.doesNotMatch(text, /riley@example\.com|828555/);
    const [m] = (JSON.parse(text) as MemberSearch).members;
    assert.deepEqual([m.contactMasked, m.nickname, m.points, m.blocked], ["r•••@example.com", "Rye", 0, false]);
    const shown = await json<RevealedContact>(t.send("POST", `/api/admin/members/${riley.id}/reveal`, {}, token));
    assert.deepEqual(shown, { phone: "", e164: "", email: "riley@example.com" });
    const csv = await (await t.send("POST", "/api/admin/export", { confirm: "export" }, token)).text();
    assert.match(csv, /\r\n,riley@example\.com,Riley,Rye,/);
  });

  test("today asks the box for its members in one call; a box before 0.34.0 is asked the old way", async () => {
    core.calls.length = 0;
    const today = await json<Today>(t.get("/api/admin/today", token));
    assert.equal(today.checkIns.length, 1);
    assert.deepEqual(core.calls.filter((c) => c !== "GET /internal/members/access"), ["POST /internal/members/many"]);
    core.many = false;
    try {
      const old = await json<Today>(t.get("/api/admin/today", token));
      assert.deepEqual(old.checkIns, today.checkIns);
    } finally {
      core.many = true;
    }
  });

  test("today lists the box's members; one deleted in the box admin is counted, not listed", async () => {
    const today = await json<Today>(t.get("/api/admin/today", token));
    // Ten hours on it is 6 AM: a new day began at 4, so only Sam's last visit is today's.
    assert.deepEqual([today.count, today.checkIns.length], [1, 1]);
    assert.equal(today.checkIns[0].contactMasked, "(•••) •••-0142");
    core.book.remove(today.checkIns[0].memberId);
    const later = await json<Today>(t.get("/api/admin/today", token));
    assert.deepEqual([later.count, later.checkIns.length], [1, 0]);
  });

  test("deleting a member here removes them from the box", async () => {
    const r = await json<Ok>(kiosk.checkIn("8285550160"));
    assert.equal(r.firstVisit, true);
    const id = core.book.findByPhone("+18285550160")!.id;
    assert.deepEqual(await json(t.send("DELETE", `/api/admin/members/${id}`, null, token)), { ok: true, visitsRemoved: 1 });
    assert.equal(core.book.findByPhone("+18285550160"), undefined);
  });

  test("the event is checked_in, and no call or event carries a number in its path", async () => {
    assert.ok(core.events.length > 0);
    assert.ok(core.events.every((e) => e.type === "checked_in"));
    assert.doesNotMatch(JSON.stringify(core.events) + core.calls.join("\n"), /828555|riley/);
  });
});

describe("moving the members this app kept to the box", () => {
  test("happens once, keeps ids where it can, and follows the ones the box already knew", async () => {
    // 0.1.0, or a box before members: two people check in, kept in members.json.
    const dataDir = mkdtempSync(path.join(os.tmpdir(), "checkin-move-"));
    const old = await startApp({ dataDir });
    const k = await old.kiosk();
    const sam = await json<Ok>(k.checkIn(SAM));
    await k.post("/api/kiosk/name", { token: sam.token, firstName: "Sam" });
    await k.checkIn("8285550177");
    const mine = await old.checkin.members.list();
    const cookie = k.cookies.get("checkin_kiosk")!;
    await old.stop();

    // The box already knows Sam's number (a POS connector made her), under its own id.
    const core = await fakeCore({ members: true, now: () => old.clock.now });
    const theirs = core.book.create({ phone: "+18285550142" }, old.clock.now - 48 * HOUR);
    await core.book.setPin(theirs.id, await hashPin("2468"));

    const t = await startApp({ dataDir: old.dataDir, coreUrl: core.url, token: TOKEN, now: old.clock.now });
    try {
      assert.equal(core.book.count(), 2);
      const moved = core.book.findByPhone("+18285550142")!;
      assert.deepEqual([moved.id, moved.firstName, moved.visitCount], [theirs.id, "Sam", 1]);
      assert.equal(core.book.findByPhone("+18285550177")!.id, mine.find((m) => m.phone === "+18285550177")!.id);
      // Nothing personal stays behind in this app's data, and today still knows who came.
      assert.doesNotMatch(readFileSync(path.join(t.dataDir, "members.json"), "utf8"), /828555/);
      assert.ok(readFileSync(path.join(t.dataDir, "visits.log"), "utf8").includes(theirs.id));
      const today = await json<Today>(t.get("/api/admin/today", await staffToken(t)));
      assert.deepEqual(today.checkIns.map((c) => c.firstName).sort(), ["", "Sam"]);

      // The kiosk staff set up before still works, and Sam's PIN (the box's) now applies.
      const kiosk = t.screen();
      kiosk.cookies.set("checkin_kiosk", cookie);
      assert.equal((await kiosk.checkIn(SAM)).status, 401);
      assert.equal((await json<Ok>(kiosk.checkIn(SAM, "2468"))).result, "already");

      // The venue turns the app's access off: no quiet fall back to a file with no PINs.
      core.manage = false;
      t.checkin.members.refresh();
      const refused = await kiosk.checkIn("8285550177");
      assert.deepEqual([refused.status, (await json<No>(refused)).code], [503, "unavailable"]);
      const state = await json<AdminState>(t.get("/api/admin/state", await staffToken(t)));
      assert.match(state.membersProblem ?? "", /Settings → Members/);
      assert.equal((await t.get("/api/admin/members", await staffToken(t))).status, 503);
      core.manage = true;
      t.checkin.members.refresh();
      assert.equal((await kiosk.checkIn("8285550177")).status, 200);

      // The box stops answering: still no file, and staff aren't sent to a setting.
      core.down = true;
      t.checkin.members.refresh();
      assert.equal((await kiosk.checkIn("8285550177")).status, 503);
      const silent = await json<AdminState>(t.get("/api/admin/state", await staffToken(t)));
      assert.match(silent.membersProblem ?? "", /isn't answering/);
      assert.doesNotMatch(silent.membersProblem ?? "", /Settings → Members/);
      assert.equal(silent.members, "box");
      core.down = false;
      t.checkin.members.refresh();
      assert.equal((await kiosk.checkIn("8285550177")).status, 200);
    } finally {
      await t.stop();
      await core.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  test("a venue that hasn't said yes yet: the app keeps its own members, then moves them", async () => {
    const core = await fakeCore({ members: true, manage: false });
    const t = await startApp({ coreUrl: core.url, token: TOKEN });
    try {
      const kiosk = boxScreen(t);
      const r = await json<Ok>(kiosk.checkIn(SAM));
      assert.deepEqual([r.firstVisit, r.canSetPin, r.canLinkPhone], [true, false, false]);
      assert.equal(core.book.count(), 0);
      const s = await json<AdminState>(t.get("/api/admin/state", await staffToken(t)));
      assert.deepEqual([s.members, s.membersProblem], ["local", null]);

      // The box doesn't answer: the app carries on with its own members and says why.
      core.down = true;
      const silent = await json<AdminState>(t.get("/api/admin/state", await staffToken(t)));
      assert.equal(silent.members, "local");
      assert.match(silent.membersProblem ?? "", /isn't answering/);
      assert.equal(silent.counts.members, 1);
      assert.equal((await json<Ok>(kiosk.checkIn(SAM))).result, "already");
      core.down = false;

      core.manage = true;
      t.checkin.members.refresh();
      const again = await json<Ok>(kiosk.checkIn(SAM));
      assert.deepEqual([again.result, again.visit, again.canSetPin], ["already", 1, true]);
      assert.equal(core.book.count(), 1);
    } finally {
      await t.stop();
      await core.close();
    }
  });
});

describe("a patron's own phone", () => {
  /** What the gateway adds for a phone on the venue's internet. */
  const AT_VENUE = { "x-bargames-via": "1", "x-bargames-on-site": "1", "x-bargames-access": "venue-ip", "x-bargames-client-ip": "192.168.30.77" };
  let core: FakeCore;
  let t: TestApp;
  let token: string;
  const phone = (headers: Record<string, string> = AT_VENUE): Screen => {
    const s = t.screen();
    s.headers = headers;
    return s;
  };
  const me = async (s: Screen) => (await json<KioskState>(s.get("/api/kiosk/me", s.headers))).phone;
  const turnOn = async (on: boolean) => assert.equal((await t.send("PUT", "/api/admin/settings", { phoneCheckIn: on }, token)).status, 200);

  before(async () => {
    core = await fakeCore({ members: true });
    t = await startApp({ coreUrl: core.url, token: TOKEN });
    token = await staffToken(t);
  });
  after(async () => {
    await t.stop();
    await core.close();
  });

  test("can't check in until staff turn it on", async () => {
    const p = phone();
    assert.deepEqual(await me(p), { allowed: false, reason: "off" });
    const r = await p.checkIn(SAM);
    assert.deepEqual([r.status, (await json<No>(r)).code], [403, "not-kiosk"]);
    assert.equal(core.book.count(), 0);
  });

  test("checks in at the venue once it's on, and is no kiosk", async () => {
    await turnOn(true);
    const p = phone();
    assert.deepEqual(await me(p), { allowed: true });
    assert.equal((await json<KioskState>(p.get("/api/kiosk/me", p.headers))).kiosk, null);
    const r = await json<Ok>(p.checkIn(SAM));
    assert.deepEqual([r.result, r.firstVisit, r.askName, r.canLinkPhone], ["welcome", true, true, true]);
    assert.equal((await p.post("/api/kiosk/name", { token: r.token, firstName: "Sam" }, p.headers)).status, 200);
    // The link comes back to the app's own page, for the phone to open itself.
    const link = await json<{ url: string }>(p.post("/api/kiosk/link", { token: r.token }, p.headers));
    assert.match(link.url, /one-time-/);
    assert.match(link.url, /next=%2F%3Flinked%3D1/);
    // Another phone can't use this one's check-in.
    const other = phone({ ...AT_VENUE, "x-bargames-client-ip": "192.168.30.78" });
    assert.equal((await other.post("/api/kiosk/pin", { token: r.token, pin: "2468" }, other.headers)).status, 410);
  });

  test("away from the venue, staff or not, and off a box: no", async () => {
    // A whitelisted address is "on site" to the box, but may be someone's home.
    for (const headers of [{ ...AT_VENUE, "x-bargames-access": "whitelist" }, { "x-bargames-via": "1", "x-bargames-on-site": "0" }, { ...STAFF, "x-bargames-on-site": "0" }, { "x-bargames-on-site": "1" }, {}]) {
      const p = phone(headers);
      assert.deepEqual(await me(p), { allowed: false, reason: "off-site" });
      assert.equal((await p.checkIn("8285550190")).status, 403);
    }
    const alone = await startApp();
    try {
      await alone.send("PUT", "/api/admin/settings", { phoneCheckIn: true }, await alone.login());
      assert.equal((await alone.screen().checkIn("8285550190")).status, 403);
    } finally {
      await alone.stop();
    }
  });

  test("the venue's own network counts as at the venue too", async () => {
    const p = phone({ ...AT_VENUE, "x-bargames-access": "local", "x-bargames-client-ip": "192.168.30.79" });
    assert.deepEqual(await me(p), { allowed: true });
  });

  test("with opening hours on: closed outside them, any time while the venue hasn't set them", async () => {
    // 8 PM in New York on a Thursday.
    const p = phone({ ...AT_VENUE, "x-bargames-client-ip": "192.168.30.83" });
    assert.equal((await t.send("PUT", "/api/admin/settings", { hoursOnly: true }, token)).status, 200);
    try {
      core.hours = undefined;
      
      assert.deepEqual(await me(p), { allowed: true });
      assert.equal((await json<AdminState>(t.get("/api/admin/state", token))).venueHours, "unset");

      core.hours = { open: "21:00", close: "02:00" };
      
      assert.deepEqual(await me(p), { allowed: false, reason: "closed" });
      const shut = await p.checkIn("8285550191");
      assert.deepEqual([shut.status, (await json<No>(shut)).code], [403, "closed"]);
      assert.equal((await json<AdminState>(t.get("/api/admin/state", token))).venueHours, "set");
      // Kiosks don't keep hours.
      assert.equal((await boxScreen(t).checkIn("8285550191")).status, 200);

      // A grace period: 8 PM is within an hour before a 9 PM opening, and the staff page keeps it.
      assert.equal((await t.send("PUT", "/api/admin/settings", { hoursEarlyMin: 60 }, token)).status, 200);
      assert.deepEqual(await me(p), { allowed: true });
      assert.equal((await t.send("PUT", "/api/admin/settings", { hoursEarlyMin: 59 }, token)).status, 200);
      assert.deepEqual(await me(p), { allowed: false, reason: "closed" });
      assert.equal((await t.send("PUT", "/api/admin/settings", { hoursEarlyMin: 241 }, token)).status, 400);
      // …and after closing: open 2 PM to 7 PM, it's 8 PM.
      core.hours = { open: "14:00", close: "19:00" };
      assert.equal((await t.send("PUT", "/api/admin/settings", { hoursEarlyMin: 0, hoursLateMin: 61 }, token)).status, 200);
      assert.deepEqual(await me(p), { allowed: true });
      assert.equal((await t.send("PUT", "/api/admin/settings", { hoursLateMin: 60 }, token)).status, 200);
      assert.deepEqual(await me(p), { allowed: false, reason: "closed" });
      await t.send("PUT", "/api/admin/settings", { hoursLateMin: 0 }, token);

      core.hours = { open: "17:00", close: "02:00" };
      
      assert.equal((await p.checkIn("8285550192")).status, 200);
    } finally {
      core.hours = undefined;
      
      await t.send("PUT", "/api/admin/settings", { hoursOnly: false }, token);
    }
  });

  test("a member's PIN is asked for on a phone too", async () => {
    await core.book.setPin(core.book.findByPhone("+18285550142")!.id, await hashPin("2468"));
    const p = phone({ ...AT_VENUE, "x-bargames-client-ip": "192.168.30.80" });
    const asked = await p.checkIn(SAM);
    assert.deepEqual([asked.status, JSON.stringify(await asked.json()).includes("Sam")], [401, false]);
    assert.equal((await json<Ok>(p.checkIn(SAM, "2468"))).firstName, "Sam");
  });

  test("one phone checks in a handful of people, not the whole room", async () => {
    const p = phone({ ...AT_VENUE, "x-bargames-client-ip": "192.168.30.81" });
    for (let i = 0; i < 5; i++) assert.equal((await p.checkIn(`82855502${10 + i}`)).status, 200);
    const sixth = await p.checkIn("8285550299");
    assert.deepEqual([sixth.status, (await json<No>(sixth)).code], [429, "slow-down"]);
    assert.equal(core.book.findByPhone("+18285550299"), undefined);
    // Another phone, and the kiosk, are not held back by it.
    assert.equal((await phone({ ...AT_VENUE, "x-bargames-client-ip": "192.168.30.82" }).checkIn("8285550299")).status, 200);
    assert.equal((await boxScreen(t).checkIn("8285550298")).status, 200);
  });

  test("turning it off stops phones; kiosks carry on", async () => {
    await turnOn(false);
    assert.equal((await phone({ ...AT_VENUE, "x-bargames-client-ip": "192.168.30.90" }).checkIn("8285550297")).status, 403);
    assert.equal((await boxScreen(t).checkIn("8285550297")).status, 200);
  });
});
