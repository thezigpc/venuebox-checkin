// The kiosk's look: the layout setting, slides and a logo. Uploads are staff only, always
// re-encoded (no metadata survives, nothing but a real image is kept), and served to any
// screen under ids that change with every upload.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import type { KioskState, MediaList } from "@checkin/shared";
import { MAX_SLIDES } from "../src/media.js";
import { json, startApp, type TestApp } from "./helpers.js";

type Media = MediaList & { ok: boolean; error?: string };

/** A small picture, with a comment and EXIF written into it, like a phone photo's. */
const picture = (w = 400, h = 300, format: "png" | "jpeg" = "png") =>
  sharp({ create: { width: w, height: h, channels: 4, background: { r: 200, g: 40, b: 90, alpha: 0.5 } } })
    .withExif({ IFD0: { Copyright: "SECRET-EXIF", ImageDescription: "home 28.1,-80.7" } })
    [format]()
    .toBuffer();

describe("kiosk look", () => {
  let t: TestApp;
  let staff: string;
  const upload = (p: string, body: Buffer | string, token: string | null = staff, type = "image/png") =>
    fetch(t.url + p, { method: "POST", headers: { "content-type": type, ...(token ? { authorization: `Bearer ${token}` } : {}) }, body });
  before(async () => {
    t = await startApp();
    staff = await t.login();
  });
  after(() => t.stop());

  test("by default: the keypad alone, logo and name shown, no slides", async () => {
    const me = await json<KioskState>(t.screen().get("/api/kiosk/me"));
    assert.deepEqual(me.look, { layout: "keypad", slideSeconds: 8, slides: [], logo: null, showLogo: true, showName: true });
  });

  test("the layout and the other choices are checked", async () => {
    for (const bad of [{ layout: "slides-top" }, { slideSeconds: 2 }, { slideSeconds: 121 }, { showLogo: "yes" }]) {
      assert.equal((await t.send("PUT", "/api/admin/settings", bad, staff)).status, 400, JSON.stringify(bad));
    }
    assert.equal((await t.send("PUT", "/api/admin/settings", { layout: "slides-right", slideSeconds: 12, showName: false }, staff)).status, 200);
    const me = await json<KioskState>(t.screen().get("/api/kiosk/me"));
    assert.deepEqual({ ...me.look, slides: undefined }, { layout: "slides-right", slideSeconds: 12, slides: undefined, logo: null, showLogo: true, showName: false });
  });

  test("only staff upload, change or delete", async () => {
    const png = await picture();
    assert.equal((await upload("/api/admin/media/slides", png, null)).status, 401);
    assert.equal((await upload("/api/admin/media/logo", png, null)).status, 401);
    assert.equal((await t.get("/api/admin/media")).status, 401);
    assert.equal((await t.send("DELETE", "/api/admin/media/logo", null)).status, 401);
    // A kiosk isn't staff either.
    const k = await t.kiosk();
    assert.equal((await k.post("/api/admin/media/slides", {})).status, 401);
  });

  test("a slide is re-encoded: a JPEG, no EXIF, at most 1920 px; any screen can load it", async () => {
    const r = await upload("/api/admin/media/slides", await picture(3000, 2000, "jpeg"), staff, "image/jpeg");
    const body = await json<Media>(r);
    assert.equal(r.status, 200, body.error);
    assert.equal(body.slides.length, 1);
    const s = body.slides[0];
    assert.match(s.id, /^[a-f0-9]{16}$/);
    assert.deepEqual([s.width, s.height], [1920, 1280]);

    const me = await json<KioskState>(t.screen().get("/api/kiosk/me"));
    assert.deepEqual(me.look.slides, [s.id]);
    const img = await t.screen().get(`/api/media/slides/${s.id}.jpg`);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get("content-type"), "image/jpeg");
    assert.equal(img.headers.get("x-content-type-options"), "nosniff");
    assert.match(img.headers.get("cache-control") ?? "", /immutable/);
    const bytes = Buffer.from(await img.arrayBuffer());
    const meta = await sharp(bytes).metadata();
    assert.equal(meta.format, "jpeg");
    assert.equal(meta.exif, undefined);
    assert.ok(!bytes.includes("SECRET-EXIF"));
  });

  test("anything but a picture is refused, and nothing is kept", async () => {
    const before = readdirSync(path.join(t.dataDir, "media")).length;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><script>alert(1)</script><rect width="100" height="100"/></svg>`;
    for (const [body, type] of [
      [svg, "image/svg+xml"],
      ["just some text", "image/png"],
      [Buffer.alloc(0), "image/png"],
    ] as const) {
      const r = await upload("/api/admin/media/slides", body, staff, type);
      assert.ok(r.status === 415 || r.status === 400, `${type}: ${r.status}`);
    }
    assert.equal((await upload("/api/admin/media/slides", await picture(20, 20))).status, 415);
    assert.equal(readdirSync(path.join(t.dataDir, "media")).length, before);
  });

  test("unknown ids and paths aren't served", async () => {
    const s = t.screen();
    for (const p of ["/api/media/slides/0123456789abcdef.jpg", "/api/media/slides/..%2Fmedia.json", "/api/media/slides/x.png", "/api/media/logo/0123456789abcdef.png", "/api/media/slides/..%2F..%2Fkiosks.json"]) {
      assert.equal((await s.get(p)).status, 404, p);
    }
  });

  test("slides are put in order and deleted; a bad order is refused", async () => {
    await upload("/api/admin/media/slides", await picture(500, 500));
    const list = await json<Media>(upload("/api/admin/media/slides", await picture(600, 400)));
    const ids = list.slides.map((s) => s.id);
    assert.equal(ids.length, 3);
    const reversed = [...ids].reverse();
    assert.deepEqual((await json<Media>(t.send("PUT", "/api/admin/media/slides/order", { ids: reversed }, staff))).slides.map((s) => s.id), reversed);
    assert.deepEqual((await json<KioskState>(t.screen().get("/api/kiosk/me"))).look.slides, reversed);
    for (const bad of [[ids[0], ids[1]], [ids[0], ids[0], ids[1]], [...ids.slice(0, 2), "0123456789abcdef"], "nope"]) {
      assert.equal((await t.send("PUT", "/api/admin/media/slides/order", { ids: bad }, staff)).status, 400);
    }
    const gone = reversed[0];
    const after = await json<Media>(t.send("DELETE", `/api/admin/media/slides/${gone}`, null, staff));
    assert.equal(after.slides.length, 2);
    assert.equal((await t.screen().get(`/api/media/slides/${gone}.jpg`)).status, 404);
    assert.ok(!existsSync(path.join(t.dataDir, "media", `slide-${gone}.jpg`)));
    assert.equal((await t.send("DELETE", `/api/admin/media/slides/${gone}`, null, staff)).status, 404);
  });

  test(`at most ${MAX_SLIDES} slides`, async () => {
    const png = await picture(100, 100);
    let have = (await json<Media>(t.get("/api/admin/media", staff))).slides.length;
    while (have < MAX_SLIDES) {
      assert.equal((await upload("/api/admin/media/slides", png)).status, 200);
      have++;
    }
    const r = await upload("/api/admin/media/slides", png);
    assert.equal(r.status, 415);
    assert.match((await json<Media>(r)).error ?? "", /at most 20/);
  });

  test("the logo: a PNG that keeps its see-through parts; replacing it drops the old one", async () => {
    const first = await json<Media>(upload("/api/admin/media/logo", await picture(1600, 800)));
    assert.ok(first.logo);
    assert.deepEqual([first.logo.width, first.logo.height], [800, 400]);
    const img = await t.screen().get(`/api/media/logo/${first.logo.id}.png`);
    assert.equal(img.headers.get("content-type"), "image/png");
    const meta = await sharp(Buffer.from(await img.arrayBuffer())).metadata();
    assert.equal(meta.hasAlpha, true);
    assert.equal((await json<KioskState>(t.screen().get("/api/kiosk/me"))).look.logo, first.logo.id);

    const second = await json<Media>(upload("/api/admin/media/logo", await picture(300, 300, "jpeg"), staff, "image/jpeg"));
    assert.notEqual(second.logo?.id, first.logo.id);
    assert.equal((await t.screen().get(`/api/media/logo/${first.logo.id}.png`)).status, 404);

    assert.equal((await json<Media>(t.send("DELETE", "/api/admin/media/logo", null, staff))).logo, null);
    assert.equal((await json<KioskState>(t.screen().get("/api/kiosk/me"))).look.logo, null);
  });

  test("the slides and logo survive a restart", async () => {
    const before = await json<Media>(t.get("/api/admin/media", staff));
    const again = await startApp({ dataDir: t.dataDir });
    try {
      const me = await json<KioskState>(again.screen().get("/api/kiosk/me"));
      assert.deepEqual(me.look.slides, before.slides.map((s) => s.id));
      assert.equal(me.look.layout, "slides-right");
      assert.equal((await again.screen().get(`/api/media/slides/${before.slides[0].id}.jpg`)).status, 200);
    } finally {
      await again.stop();
    }
  });
});
