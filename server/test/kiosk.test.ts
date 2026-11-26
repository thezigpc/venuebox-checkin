// Only kiosks can check people in: the one-time link and code, the signed cookie, revoking.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { KioskList, KioskState, NewKioskInvite } from "@checkin/shared";
import { CLAIM_FAILS_PER_IP } from "../src/app.js";
import { INVITE_TTL_MS, readCookie } from "../src/kiosks.js";
import { json, startApp, type TestApp } from "./helpers.js";

const SAM = "8285550142";
const tokenOf = (invite: NewKioskInvite) => new URL(invite.path, "http://x").searchParams.get("setup")!;

describe("kiosks", () => {
  let t: TestApp;
  let staff: string;
  const add = async (name?: string) => (await json<{ invite: NewKioskInvite }>(t.send("POST", "/api/admin/kiosks", { name }, staff))).invite;
  before(async () => {
    t = await startApp();
    staff = await t.login();
  });
  after(() => t.stop());

  test("a screen without the cookie isn't a kiosk and can't check anyone in", async () => {
    const s = t.screen();
    const me = await json<KioskState>(s.get("/api/kiosk/me"));
    assert.equal(me.kiosk, null);
    assert.equal(me.country, "US");
    const r = await s.checkIn(SAM);
    assert.equal(r.status, 403);
    assert.deepEqual(await r.json(), { ok: false, code: "not-kiosk", error: "This screen isn't set up as a check-in kiosk." });
    assert.equal((await s.post("/api/kiosk/name", { nameToken: "x", firstName: "Sam" })).status, 403);
    assert.equal(await t.checkin.members.count(), 0);
  });

  test("staff sign-in alone doesn't make a browser a kiosk", async () => {
    const r = await t.send("POST", "/api/kiosk/checkin", { number: SAM }, staff);
    assert.equal(r.status, 403);
  });

  test("the link sets a long-lived, HttpOnly cookie and works once", async () => {
    const invite = await add("Front door");
    assert.match(invite.path, /^\/kiosk\?setup=[A-Za-z0-9_-]{43}$/);
    assert.match(invite.code, /^\d{8}$/);
    assert.equal(Date.parse(invite.expiresAt), t.clock.now + INVITE_TTL_MS);
    assert.deepEqual((await json<KioskList>(t.get("/api/admin/kiosks", staff))).invites.map((i) => i.name), ["Front door"]);

    const s = t.screen();
    assert.equal((await s.post("/api/kiosk/claim", { token: tokenOf(invite) })).status, 200);
    const [setCookie] = s.lastSetCookie;
    assert.match(setCookie, /^checkin_kiosk=v1\.[a-f0-9]{16}\.[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=34560000$/);
    assert.equal((await json<KioskState>(s.get("/api/kiosk/me"))).kiosk?.name, "Front door");
    assert.equal((await s.checkIn(SAM)).status, 200);

    // The same link on a second device (someone photographed it) does nothing.
    const thief = t.screen();
    assert.equal((await thief.post("/api/kiosk/claim", { token: tokenOf(invite) })).status, 404);
    assert.equal((await thief.post("/api/kiosk/claim", { code: invite.code })).status, 404);
    assert.equal((await thief.checkIn(SAM)).status, 403);

    const list = await json<KioskList>(t.get("/api/admin/kiosks", staff));
    assert.deepEqual(list.kiosks.map((k) => k.name), ["Front door"]);
    assert.deepEqual(list.invites, []);
    assert.ok(list.kiosks[0].lastCheckInAt);
  });

  test("the typed code works too, once (for a screen that can't open a link)", async () => {
    const invite = await add("Box touch screen");
    const s = t.screen();
    assert.equal((await s.post("/api/kiosk/claim", { code: "00000000" })).status, 404);
    assert.equal((await s.post("/api/kiosk/claim", { code: invite.code })).status, 200);
    assert.equal((await json<KioskState>(s.get("/api/kiosk/me"))).kiosk?.name, "Box touch screen");
    assert.equal((await t.screen().post("/api/kiosk/claim", { token: tokenOf(invite) })).status, 404);
  });

  test("a link or code runs out after 15 minutes", async () => {
    const invite = await add();
    t.clock.now += INVITE_TTL_MS + 1;
    assert.equal((await t.screen().post("/api/kiosk/claim", { token: tokenOf(invite) })).status, 404);
    assert.equal((await t.screen().post("/api/kiosk/claim", { code: invite.code })).status, 404);
    assert.deepEqual((await json<KioskList>(t.get("/api/admin/kiosks", staff))).invites, []);
  });

  test("staff can cancel a link before it's used", async () => {
    const invite = await add("Never mind");
    assert.equal((await t.send("DELETE", `/api/admin/kiosks/invites/${invite.id}`, null, staff)).status, 200);
    assert.equal((await t.screen().post("/api/kiosk/claim", { token: tokenOf(invite) })).status, 404);
  });

  test("guessing setup codes is cut off", async () => {
    t.checkin.limiter.clear();
    const invite = await add("Guess me");
    const s = t.screen();
    for (let i = 0; i < CLAIM_FAILS_PER_IP; i++) assert.equal((await s.post("/api/kiosk/claim", { code: String(10000000 + i) })).status, 404);
    // Even the right code is refused now, from this address.
    assert.equal((await s.post("/api/kiosk/claim", { code: invite.code })).status, 429);
    t.clock.now += 10 * 60_000 + 1;
    assert.equal((await s.post("/api/kiosk/claim", { code: invite.code })).status, 200);
  });

  test("a forged or altered cookie is refused and cleared", async () => {
    const real = await t.kiosk("Real");
    const value = real.cookies.get("checkin_kiosk")!;
    const [, id, sig] = value.split(".");
    const forged = [
      `v1.${id}.${"A".repeat(43)}`,
      `v1.${"0".repeat(16)}.${sig}`,
      `v1.${id}.${createHmac("sha256", "guess").update(`checkin-kiosk.v1.${id}`).digest("base64url")}`,
      `v2.${id}.${sig}`,
      `v1.${id}`,
      `${id}`,
      "",
      "x".repeat(500),
    ];
    for (const bad of forged) {
      const s = t.screen();
      s.cookies.set("checkin_kiosk", bad);
      assert.equal((await s.checkIn(SAM)).status, 403, bad);
      const me = await s.get("/api/kiosk/me");
      assert.equal((await json<KioskState>(me)).kiosk, null, bad);
      if (bad) assert.match(s.lastSetCookie[0] ?? "", /^checkin_kiosk=; Path=\/; HttpOnly; SameSite=Lax; Max-Age=0$/, bad);
    }
    // The real one still works.
    assert.equal((await real.checkIn(SAM)).status, 200);
  });

  test("staff rename and revoke; a revoked kiosk stops at once", async () => {
    const s = await t.kiosk("Patio");
    const list = await json<KioskList>(t.get("/api/admin/kiosks", staff));
    const patio = list.kiosks.find((k) => k.name === "Patio")!;

    assert.equal((await t.send("PUT", `/api/admin/kiosks/${patio.id}`, { name: "  Patio bar  " }, staff)).status, 200);
    assert.equal((await t.send("PUT", `/api/admin/kiosks/${patio.id}`, { name: "   " }, staff)).status, 400);
    assert.equal((await json<KioskState>(s.get("/api/kiosk/me"))).kiosk?.name, "Patio bar");

    assert.equal((await t.send("DELETE", `/api/admin/kiosks/${patio.id}`, null, staff)).status, 200);
    assert.equal((await s.checkIn(SAM)).status, 403);
    assert.equal((await json<KioskState>(s.get("/api/kiosk/me"))).kiosk, null);
    assert.equal(s.cookies.has("checkin_kiosk"), false, "the dead cookie is cleared");
    assert.equal((await t.send("DELETE", `/api/admin/kiosks/${patio.id}`, null, staff)).status, 404);
  });

  test("the page renews the cookie when it loads", async () => {
    const s = await t.kiosk("Renew");
    await s.get("/api/kiosk/me");
    assert.deepEqual(s.lastSetCookie, []);
    await s.get("/api/kiosk/me?renew=1");
    assert.match(s.lastSetCookie[0], /Max-Age=34560000/);
  });

  test("the signing secret stays in /data and never reaches a page", async () => {
    const stored = JSON.parse(readFileSync(path.join(t.dataDir, "kiosks.json"), "utf8")) as { secret: string };
    assert.match(stored.secret, /^[a-f0-9]{64}$/);
    for (const p of ["/api/kiosk/me", "/api/config", "/health"]) assert.ok(!(await (await t.get(p)).text()).includes(stored.secret), p);
    for (const p of ["/api/admin/kiosks", "/api/admin/state"]) assert.ok(!(await (await t.get(p, staff)).text()).includes(stored.secret), p);
  });

  test("kiosk answers are never cached", async () => {
    const s = await t.kiosk("Cache");
    assert.equal((await s.get("/api/kiosk/me")).headers.get("cache-control"), "no-store");
    assert.equal((await s.checkIn(SAM)).headers.get("cache-control"), "no-store");
  });

  test("readCookie", () => {
    assert.equal(readCookie("a=1; checkin_kiosk=v1.x.y; b=2", "checkin_kiosk"), "v1.x.y");
    assert.equal(readCookie("xcheckin_kiosk=nope", "checkin_kiosk"), undefined);
    assert.equal(readCookie(undefined, "checkin_kiosk"), undefined);
  });
});

describe("kiosk cookie over HTTPS and under a path", () => {
  test("Secure behind HTTPS; the path is the app's prefix", async () => {
    const t = await startApp({ basePath: "/checkin" });
    try {
      const staff = await t.login();
      const { invite } = await json<{ invite: NewKioskInvite }>(t.send("POST", "/api/admin/kiosks", { name: "iPad" }, staff));
      const s = t.screen();
      await s.post("/api/kiosk/claim", { token: tokenOf(invite) }, { "x-forwarded-proto": "https" });
      assert.match(s.lastSetCookie[0], /; Path=\/checkin\/; HttpOnly; SameSite=Lax; Max-Age=34560000; Secure$/);
    } finally {
      await t.stop();
    }
  });
});
