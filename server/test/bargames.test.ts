// Bar Games: standalone stays standalone; on a (fake) box the venue's name, the check-in
// event (no phone, no name), staff sign-in through the box, and the page under a prefix.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { NewKioskInvite, Today } from "@checkin/shared";
import { fakeCore, HOUR, json, startApp, TOKEN, type FakeCore, type TestApp } from "./helpers.js";

/** What the box's gateway adds for a browser signed in to the box admin. */
const STAFF = { "x-bargames-via": "1", "x-bargames-staff": "1" };

async function until(fn: () => boolean, ms = 2000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timed out");
    await wait(20);
  }
}

describe("standalone", () => {
  let t: TestApp;
  before(async () => (t = await startApp({ gameName: "Kava Check-in" })));
  after(() => t.stop());

  test("venue.json says standalone and the name is GAME_NAME, then the admin's setting", async () => {
    assert.equal((await json<{ standalone: boolean }>(t.get("/__bargames/venue.json"))).standalone, true);
    assert.equal((await json<{ gameName: string }>(t.get("/api/config"))).gameName, "Kava Check-in");
    await t.send("PUT", "/api/admin/settings", { name: "The Root Bar" }, await t.login());
    assert.equal((await json<{ gameName: string }>(t.get("/api/config"))).gameName, "The Root Bar");
  });

  test("gateway staff headers are ignored standalone", async () => {
    const status = await json<{ trusted: boolean; venueLogin: boolean }>(t.get("/api/admin/status", undefined, STAFF));
    assert.equal(status.trusted, false);
    assert.equal(status.venueLogin, false);
    assert.equal((await t.send("POST", "/api/admin/trusted", null, undefined, STAFF)).status, 403);
    assert.equal((await t.send("POST", "/api/admin/login", { password: "box-password" })).status, 401);
  });

  test("a spoofed prefix header doesn't move the cookie standalone", async () => {
    const { invite } = await json<{ invite: NewKioskInvite }>(t.send("POST", "/api/admin/kiosks", {}, await t.login()));
    const s = t.screen();
    await s.post("/api/kiosk/claim", { code: invite.code }, { "x-forwarded-prefix": "/elsewhere" });
    assert.match(s.lastSetCookie[0], /; Path=\/; /);
  });

  test("status needs the box's token; health answers", async () => {
    assert.equal((await t.get("/__bargames/status")).status, 401);
    assert.deepEqual(await json(t.get("/health")), { ok: true });
  });
});

describe("on a box", () => {
  let core: FakeCore;
  let t: TestApp;
  before(async () => {
    core = await fakeCore();
    t = await startApp({ coreUrl: core.url, token: TOKEN, gameName: "Kava Check-in" });
  });
  after(async () => {
    await t.stop();
    await core.close();
  });

  const staffToken = async () => (await json<{ token: string }>(t.send("POST", "/api/admin/trusted", null, undefined, STAFF))).token;

  test("the venue's name for the app; status lists no rooms", async () => {
    assert.equal((await json<{ gameName: string }>(t.get("/api/config"))).gameName, "Check-in at Test Bar");
    const r = await fetch(t.url + "/__bargames/status", { headers: { authorization: `Bearer ${TOKEN}` } });
    assert.deepEqual(await r.json(), { rooms: [] });
  });

  test("guests can't claim the staff page; the box's password and staff sign-in work", async () => {
    const guest = await json<{ venueLogin: boolean; setupAllowed: boolean }>(t.get("/api/admin/status"));
    assert.deepEqual([guest.venueLogin, guest.setupAllowed], [true, false]);
    assert.equal((await t.send("POST", "/api/admin/setup", { password: "guest-grabs-it" })).status, 403);
    assert.equal((await t.send("POST", "/api/admin/login", { password: "box-password" })).status, 200);
    assert.equal((await t.get("/api/admin/today", await staffToken())).status, 200);
    // Without the gateway's word there's no shortcut.
    assert.equal((await t.send("POST", "/api/admin/trusted", null, undefined, { "x-bargames-staff": "1" })).status, 403);
  });

  test("being on the venue's Wi-Fi, or being staff, doesn't make a screen a kiosk", async () => {
    const s = t.screen();
    assert.equal((await s.post("/api/kiosk/checkin", { number: "8285550142" }, { ...STAFF, "x-bargames-access": "local" })).status, 403);
  });

  test("the kiosk cookie's path follows the gateway's prefix", async () => {
    const { invite } = await json<{ invite: NewKioskInvite }>(t.send("POST", "/api/admin/kiosks", { name: "Door" }, await staffToken()));
    const s = t.screen();
    const via = { "x-bargames-via": "1", "x-forwarded-proto": "https", "x-forwarded-prefix": "/checkin" };
    assert.equal((await s.post("/api/kiosk/claim", { code: invite.code }, via)).status, 200);
    assert.match(s.lastSetCookie[0], /; Path=\/checkin\/; HttpOnly; SameSite=Lax; Max-Age=34560000; Secure$/);
    // A prefix that isn't a plain path is ignored.
    await s.get("/api/kiosk/me?renew=1", { ...via, "x-forwarded-prefix": "/x; Domain=evil.example" });
    assert.match(s.lastSetCookie[0], /; Path=\/; /);
  });

  test("each new visit emits the event with a count and nothing personal", async () => {
    const kiosk = t.screen();
    const { invite } = await json<{ invite: NewKioskInvite }>(t.send("POST", "/api/admin/kiosks", { name: "Bar" }, await staffToken()));
    await kiosk.post("/api/kiosk/claim", { code: invite.code });
    core.events.length = 0;

    const first = await json<{ nameToken: string }>(kiosk.checkIn("8285550142"));
    await kiosk.post("/api/kiosk/name", { nameToken: first.nameToken, firstName: "Sam" });
    await kiosk.checkIn("8285550142"); // already checked in: no event
    t.clock.now += 5 * HOUR;
    await kiosk.checkIn("8285550142");
    await until(() => core.events.length >= 2);
    await wait(50);

    assert.deepEqual(
      core.events.map((e) => ({ type: e.type, data: e.data })),
      [
        { type: "x-checkin-checked-in", data: { visit: 1, firstVisit: true } },
        { type: "x-checkin-checked-in", data: { visit: 2, firstVisit: false } },
      ],
    );
    const sent = JSON.stringify(core.events);
    assert.doesNotMatch(sent, /828|0142|Sam/);
  });

  test("today uses the venue's time zone", async () => {
    const today = await json<Today>(t.get("/api/admin/today", await staffToken()));
    // The clock is 1 AM New York after the 5-hour jump: the day began at 4 AM the day before.
    assert.equal(today.since, "2026-11-26T09:00:00.000Z");
    assert.equal(today.count, 2);
  });
});

function fakeDist(): string {
  const dist = mkdtempSync(path.join(os.tmpdir(), "checkin-dist-"));
  mkdirSync(path.join(dist, "assets"));
  writeFileSync(path.join(dist, "index.html"), '<!doctype html><html><head><meta charset="UTF-8"><script type="module" src="./assets/index-x.js"></script></head><body><div id="root"></div></body></html>');
  writeFileSync(path.join(dist, "assets", "index-x.js"), "console.log(1)");
  return dist;
}

describe("under a path prefix (SDK 0.10.0)", () => {
  let t: TestApp;
  before(async () => (t = await startApp({ clientDist: fakeDist(), basePath: "/checkin" })));
  after(() => t.stop());

  test("every page gets the prefix injected; the API keeps its routes", async () => {
    for (const p of ["/", "/kiosk", "/kiosk?setup=abc", "/admin"]) {
      const r = await t.get(p);
      assert.equal(r.status, 200, p);
      assert.match(await r.text(), /<meta name="bargames-base" content="\/checkin"><base href="\/checkin\/">/, p);
    }
    assert.equal((await t.get("/assets/index-x.js")).status, 200);
    assert.equal((await t.get("/api/kiosk/me")).status, 200);
    assert.equal((await t.get("/api/nope")).status, 404);
    assert.notEqual((await json<{ build: string }>(t.get("/api/kiosk/me"))).build, "dev");
  });
});
