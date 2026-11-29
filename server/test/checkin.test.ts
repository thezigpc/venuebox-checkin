// Check-in rules: members and visits, the repeat window, first names, retention, delete and
// export, and what the staff page gets to see.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { AdminState, CheckInResponse, MemberSearch, RevealedContact, Today } from "@checkin/shared";
import { CHECKINS_PER_MINUTE } from "../src/app.js";
import type { CheckInHooks } from "../src/hooks.js";
import { DAY, HOUR, json, startApp, type Screen, type TestApp } from "./helpers.js";

type Ok = Extract<CheckInResponse, { ok: true }>;
const SAM = "8285550142";
const ANA = "8285550177";

describe("checking in", () => {
  let t: TestApp;
  let kiosk: Screen;
  before(async () => {
    t = await startApp();
    kiosk = await t.kiosk();
  });
  after(() => t.stop());

  test("a first visit makes a member, stored in E.164, and offers the name step", async () => {
    const r = await json<Ok>(kiosk.checkIn(SAM));
    // Standalone there's no box to keep PINs or link phones.
    assert.deepEqual({ ...r, token: "" }, { ok: true, result: "welcome", firstVisit: true, visit: 1, firstName: "", token: "", askName: true, canSetPin: false, canLinkPhone: false });
    assert.ok(r.token);
    const m = await t.checkin.members.findByPhone("+18285550142");
    assert.ok(m);
    assert.equal(m.visitCount, 1);
    assert.equal(m.firstSeen, new Date(t.clock.now).toISOString());
    assert.deepEqual(m.consent, { sms: { status: "none", at: null }, email: { status: "none", at: null } });

    const named = await json<{ ok: boolean; firstName: string }>(kiosk.post("/api/kiosk/name", { token: r.token, firstName: " Sam " }));
    assert.deepEqual(named, { ok: true, firstName: "Sam" });
    // The token worked once.
    assert.equal((await kiosk.post("/api/kiosk/name", { token: r.token, firstName: "Mallory" })).status, 410);
    assert.equal((await t.checkin.members.findByPhone("+18285550142"))?.firstName, "Sam");
  });

  test("the same number inside the window is the same visit", async () => {
    t.clock.now += 3 * HOUR + 59 * 60_000;
    const r = await json<Ok>(kiosk.checkIn("(828) 555-0142"));
    assert.deepEqual({ ...r, token: "" }, { ok: true, result: "already", firstVisit: false, visit: 1, firstName: "Sam", token: "", askName: false, canSetPin: false, canLinkPhone: false });
    assert.equal(t.checkin.visits.count(), 1);
  });

  test("after the window it's a new visit, with no name step", async () => {
    t.clock.now += 2 * 60_000; // 4 h 1 min after the first
    const r = await json<Ok>(kiosk.checkIn(SAM));
    assert.deepEqual({ ...r, token: "" }, { ok: true, result: "welcome", firstVisit: false, visit: 2, firstName: "Sam", token: "", askName: false, canSetPin: false, canLinkPhone: false });
    // A returning member's token can't be used to rename them.
    assert.equal((await kiosk.post("/api/kiosk/name", { token: r.token, firstName: "Mallory" })).status, 410);
    // Standalone: no PINs, no phone links.
    assert.equal((await kiosk.post("/api/kiosk/pin", { token: r.token, pin: "1234" })).status, 503);
    assert.equal((await kiosk.post("/api/kiosk/link", { token: r.token })).status, 503);
    assert.equal((await t.screen().post("/api/kiosk/pin", { token: r.token, pin: "1234" })).status, 403);
    assert.equal(t.checkin.visits.count(), 2);
    // The window runs from the latest visit, not the first.
    t.clock.now += 3 * HOUR;
    assert.equal((await json<Ok>(kiosk.checkIn(SAM))).result, "already");
  });

  test("the window is the venue's setting", async () => {
    const token = await t.login();
    assert.equal((await t.send("PUT", "/api/admin/settings", { repeatWindowHours: 1 }, token)).status, 200);
    const r = await json<Ok>(kiosk.checkIn(SAM)); // 3 h after the last visit
    assert.deepEqual([r.result, r.visit], ["welcome", 3]);
    await t.send("PUT", "/api/admin/settings", { repeatWindowHours: 4 }, token);
  });

  test("numbers that aren't phone numbers are refused, and make no member", async () => {
    const before = await t.checkin.members.count();
    for (const bad of ["828", "0000000000", "", "82855501420000"]) {
      const r = await kiosk.checkIn(bad);
      assert.equal(r.status, 400, bad);
      assert.equal((await json<CheckInResponse>(r)).ok, false);
    }
    assert.equal((await kiosk.post("/api/kiosk/checkin", { number: 8285550142 })).status, 400);
    assert.equal((await kiosk.post("/api/kiosk/checkin", "not json")).status, 400);
    assert.equal(await t.checkin.members.count(), before);
  });

  test("the country setting decides how a number is read", async () => {
    const token = await t.login();
    await t.send("PUT", "/api/admin/settings", { country: "GB" }, token);
    assert.equal((await kiosk.checkIn(SAM)).status, 400);
    assert.equal((await json<Ok>(kiosk.checkIn("07400123456"))).firstVisit, true);
    assert.ok(await t.checkin.members.findByPhone("+447400123456"));
    await t.send("PUT", "/api/admin/settings", { country: "US" }, token);
  });

  test("a bad first name is refused; skipping it is fine", async () => {
    const r = await json<Ok>(kiosk.checkIn(ANA));
    assert.equal((await kiosk.post("/api/kiosk/name", { token: r.token, firstName: "=HYPERLINK(1)" })).status, 400);
    assert.equal((await t.checkin.members.findByPhone("+18285550177"))?.firstName, "");
    // Still usable after a refused try.
    assert.equal((await kiosk.post("/api/kiosk/name", { token: r.token, firstName: "Ana" })).status, 200);
  });

  test("a name token is tied to its kiosk and runs out", async () => {
    const other = await t.kiosk("Counter");
    const a = await json<Ok>(kiosk.checkIn("8285550101"));
    assert.equal((await other.post("/api/kiosk/name", { token: a.token, firstName: "Eve" })).status, 410);
    const b = await json<Ok>(kiosk.checkIn("8285550102"));
    t.clock.now += 6 * 60_000;
    assert.equal((await kiosk.post("/api/kiosk/name", { token: b.token, firstName: "Late" })).status, 410);
    assert.equal((await t.checkin.members.findByPhone("+18285550102"))?.firstName, "");
  });

  test("two kiosks typing the same new number at once make one member", async () => {
    const other = await t.kiosk("Patio");
    const [a, b] = await Promise.all([json<Ok>(kiosk.checkIn("8285550103")), json<Ok>(other.checkIn("8285550103"))]);
    assert.deepEqual([a.result, b.result].sort(), ["already", "welcome"]);
    assert.equal((await t.checkin.members.search({ digits: "0103" }, 10)).total, 1);
  });

  test("a kiosk can't check people in faster than a person could", async () => {
    t.checkin.limiter.clear();
    const fresh = await t.kiosk("Busy");
    for (let i = 0; i < CHECKINS_PER_MINUTE; i++) assert.notEqual((await fresh.checkIn("828")).status, 429);
    assert.equal((await fresh.checkIn(SAM)).status, 429);
    t.clock.now += 61_000;
    assert.equal((await fresh.checkIn(SAM)).status, 200);
  });
});

describe("the staff page", () => {
  let t: TestApp;
  let kiosk: Screen;
  let token: string;
  before(async () => {
    t = await startApp();
    kiosk = await t.kiosk();
    token = await t.login();
    const sam = await json<Ok>(kiosk.checkIn(SAM));
    await kiosk.post("/api/kiosk/name", { token: sam.token, firstName: "Sam" });
    t.clock.now += 60_000;
    const ana = await json<Ok>(kiosk.checkIn(ANA));
    await kiosk.post("/api/kiosk/name", { token: ana.token, firstName: "Ana" });
    t.clock.now += 60_000;
    await kiosk.checkIn("8285559142"); // no name; also ends in 9142
  });
  after(() => t.stop());

  test("needs a staff session, every route", async () => {
    for (const p of ["/today", "/members", "/kiosks", "/state"]) assert.equal((await t.get(`/api/admin${p}`)).status, 401, p);
    assert.equal((await t.send("POST", "/api/admin/export", { confirm: "export" })).status, 401);
    assert.equal((await t.send("POST", "/api/admin/kiosks", { name: "x" })).status, 401);
    assert.equal((await t.send("DELETE", "/api/admin/members/0123456789abcdef", null)).status, 401);
    // A kiosk is not staff.
    assert.equal((await kiosk.get("/api/admin/members")).status, 401);
  });

  test("today: newest first, counted, numbers masked", async () => {
    const r = await t.get("/api/admin/today", token);
    const text = await r.text();
    const today = JSON.parse(text) as Today;
    assert.equal(today.count, 3);
    assert.deepEqual(today.checkIns.map((c) => c.firstName), ["", "Ana", "Sam"]);
    assert.deepEqual(today.checkIns.map((c) => c.contactMasked), ["(•••) •••-9142", "(•••) •••-0177", "(•••) •••-0142"]);
    assert.ok(today.checkIns.every((c) => c.firstVisit && c.visit === 1));
    assert.doesNotMatch(text, /828555|8285550142/);
    // 8 PM in New York: the day began at 4 AM local (the server's zone standalone).
    assert.ok(Date.parse(today.since) <= t.clock.now && t.clock.now - Date.parse(today.since) < DAY);
  });

  test("yesterday's check-ins aren't in today", async () => {
    t.clock.now += DAY;
    assert.equal((await json<Today>(t.get("/api/admin/today", token))).count, 0);
    t.clock.now -= DAY;
  });

  test("members: search by the last four digits or a name; never a full number", async () => {
    const all = await t.get("/api/admin/members", token);
    const allText = await all.text();
    assert.equal((JSON.parse(allText) as MemberSearch).total, 3);
    assert.doesNotMatch(allText, /828555|\+1/);

    const byDigits = await json<MemberSearch>(t.get("/api/admin/members?q=0142", token));
    assert.deepEqual(byDigits.members.map((m) => m.firstName), ["Sam"]);
    const shared = await json<MemberSearch>(t.get("/api/admin/members?q=142", token));
    assert.equal(shared.total, 2);
    const byName = await json<MemberSearch>(t.get("/api/admin/members?q=an", token));
    assert.deepEqual(byName.members.map((m) => m.firstName), ["Ana"]);
    assert.equal((await json<MemberSearch>(t.get("/api/admin/members?q=zzz", token))).total, 0);
    assert.deepEqual(byDigits.members[0].smsConsent, "none");
  });

  test("staff reveal one member's number on purpose", async () => {
    const [sam] = (await json<MemberSearch>(t.get("/api/admin/members?q=0142", token))).members;
    assert.equal((await t.send("POST", `/api/admin/members/${sam.id}/reveal`, {})).status, 401);
    const r = await json<RevealedContact>(t.send("POST", `/api/admin/members/${sam.id}/reveal`, {}, token));
    assert.deepEqual(r, { phone: "(828) 555-0142", e164: "+18285550142", email: "" });
    assert.equal((await t.send("POST", "/api/admin/members/ffffffffffffffff/reveal", {}, token)).status, 404);
  });

  test("export: a CSV of every member, only with the confirmation", async () => {
    assert.equal((await t.send("POST", "/api/admin/export", {}, token)).status, 400);
    assert.equal((await t.send("POST", "/api/admin/export", { confirm: "yes" }, token)).status, 400);
    const r = await t.send("POST", "/api/admin/export", { confirm: "export" }, token);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type") ?? "", /text\/csv/);
    assert.match(r.headers.get("content-disposition") ?? "", /attachment; filename="members-\d{4}-\d\d-\d\d\.csv"/);
    assert.equal(r.headers.get("cache-control"), "no-store");
    const lines = (await r.text()).trim().split("\r\n");
    assert.equal(lines[0], "phone,email,first_name,nickname,first_seen,last_seen,visits,points,sms_consent,email_consent");
    assert.equal(lines.length, 4);
    assert.match(lines[1], /^\+18285550142,,Sam,,2026-11-27T01:00:00\.000Z,2026-11-27T01:00:00\.000Z,1,0,none,none$/);
  });

  test("delete a member: the member and their visits are gone", async () => {
    const [ana] = (await json<MemberSearch>(t.get("/api/admin/members?q=ana", token))).members;
    const r = await json<{ ok: boolean; visitsRemoved: number }>(t.send("DELETE", `/api/admin/members/${ana.id}`, null, token));
    assert.deepEqual(r, { ok: true, visitsRemoved: 1 });
    assert.equal(await t.checkin.members.findByPhone("+18285550177"), undefined);
    assert.equal((await json<Today>(t.get("/api/admin/today", token))).count, 2);
    assert.equal((await t.send("DELETE", `/api/admin/members/${ana.id}`, null, token)).status, 404);
    // Nothing of them left on disk.
    for (const f of ["members.json", "visits.log"]) {
      const text = readFileSync(path.join(t.dataDir, f), "utf8");
      assert.doesNotMatch(text, /8285550177/, f);
      assert.ok(!text.includes(ana.id), f);
    }
    // Checking in again starts from nothing.
    const again = await json<Ok>(kiosk.checkIn(ANA));
    assert.deepEqual([again.firstVisit, again.visit, again.firstName], [true, 1, ""]);
  });

  test("state and settings", async () => {
    const s = await json<AdminState>(t.get("/api/admin/state", token));
    assert.deepEqual(s.settings, { name: "", repeatWindowHours: 4, country: "US", retentionDays: 365, phoneCheckIn: false, hoursOnly: false, hoursEarlyMin: 0, hoursLateMin: 0, layout: "keypad", slideSeconds: 8, showLogo: true, showName: true });
    assert.deepEqual(s.counts, { members: 3, visits: 3, kiosks: 1 });
    assert.equal(s.onBox, false);
    assert.deepEqual([s.members, s.membersProblem, s.countryFromVenue], ["local", null, false]);
    assert.equal((await t.send("PUT", "/api/admin/settings", { retentionDays: 3 }, token)).status, 400);
    assert.equal((await t.send("PUT", "/api/admin/settings", { country: "Narnia" }, token)).status, 400);
  });
});

describe("retention", () => {
  let t: TestApp;
  before(async () => (t = await startApp()));
  after(() => t.stop());

  test("visits older than the setting are deleted; members and their counts stay", async () => {
    const kiosk = await t.kiosk();
    const token = await t.login();
    await kiosk.checkIn(SAM);
    t.clock.now += 200 * DAY;
    await kiosk.checkIn(SAM);
    await kiosk.checkIn(ANA);
    t.clock.now += 200 * DAY; // the first visit is 400 days old, the others 200
    assert.equal(t.checkin.visits.count(), 3);
    assert.equal(await t.checkin.sweep(), 1);
    assert.equal(t.checkin.visits.count(), 2);
    const sam = await t.checkin.members.findByPhone("+18285550142");
    assert.equal(sam?.visitCount, 2);

    // A shorter setting takes effect when it's saved.
    assert.equal((await t.send("PUT", "/api/admin/settings", { retentionDays: 90 }, token)).status, 200);
    assert.equal(t.checkin.visits.count(), 0);
    assert.equal(readFileSync(path.join(t.dataDir, "visits.log"), "utf8"), "");
    assert.equal(await t.checkin.members.count(), 2);
  });

  test("old visits are swept when the app starts", async () => {
    const dataDir = t.dataDir;
    const kiosk = await t.kiosk();
    await t.send("PUT", "/api/admin/settings", { retentionDays: 365 }, await t.login());
    await kiosk.checkIn("8285550111");
    assert.equal(t.checkin.visits.count(), 1);
    const later = await startApp({ dataDir, now: t.clock.now + 366 * DAY });
    try {
      assert.equal(later.checkin.visits.count(), 0);
      assert.equal(await later.checkin.members.count(), 3);
    } finally {
      await later.stop();
    }
  });
});

describe("what's kept", () => {
  test("members, visits and kiosks survive a restart; a kiosk's cookie still works", async () => {
    const t = await startApp();
    const kiosk = await t.kiosk("Door");
    const first = await json<Ok>(kiosk.checkIn(SAM));
    await kiosk.post("/api/kiosk/name", { token: first.token, firstName: "Sam" });
    const cookie = kiosk.cookies.get("checkin_kiosk");
    const dataDir = t.dataDir;
    t.checkin.close();

    const again = await startApp({ dataDir, now: t.clock.now + 5 * HOUR });
    try {
      const screen = again.screen();
      screen.cookies.set("checkin_kiosk", cookie!);
      const r = await json<Ok>(screen.checkIn(SAM));
      assert.deepEqual({ ...r, token: "" }, { ok: true, result: "welcome", firstVisit: false, visit: 2, firstName: "Sam", token: "", askName: false, canSetPin: false, canLinkPhone: false });
      assert.equal(again.checkin.visits.count(), 2);
      for (const f of ["members.json", "visits.log", "kiosks.json", "settings.json"]) {
        if (f !== "settings.json") assert.ok(existsSync(path.join(dataDir, f)), f);
      }
    } finally {
      await again.stop();
      await t.stop();
    }
  });

  test("a half-written visit line is dropped, not fatal", async () => {
    const t = await startApp();
    const kiosk = await t.kiosk();
    await kiosk.checkIn(SAM);
    const { appendFileSync } = await import("node:fs");
    appendFileSync(path.join(t.dataDir, "visits.log"), "17998");
    t.checkin.close();
    const again = await startApp({ dataDir: t.dataDir, now: t.clock.now });
    try {
      assert.equal(again.checkin.visits.count(), 1);
      assert.match(readFileSync(path.join(t.dataDir, "visits.log"), "utf8"), /^\d+,[a-f0-9]{16},1\n$/);
    } finally {
      await again.stop();
      await t.stop();
    }
  });
});

describe("check-in hooks (the seam for rewards, POS and SMS)", () => {
  test("called once per new visit, never for a repeat, and a failing hook changes nothing", async () => {
    const seen: { phone: string; n: number }[] = [];
    const hooks: CheckInHooks[] = [
      { onCheckIn: () => Promise.reject(new Error("POS is down")) },
      { onCheckIn: (member, visit) => void seen.push({ phone: member.phone, n: visit.n }) },
    ];
    const t = await startApp({ hooks });
    try {
      const kiosk = await t.kiosk();
      assert.equal((await kiosk.checkIn(SAM)).status, 200);
      assert.equal((await kiosk.checkIn(SAM)).status, 200); // already checked in
      t.clock.now += 5 * HOUR;
      assert.equal((await kiosk.checkIn(SAM)).status, 200);
      await new Promise((r) => setTimeout(r, 20));
      assert.deepEqual(seen, [
        { phone: "+18285550142", n: 1 },
        { phone: "+18285550142", n: 2 },
      ]);
    } finally {
      await t.stop();
    }
  });
});
