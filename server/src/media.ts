// The kiosk's look: slides staff upload (shown beside the keypad) and a logo. Nothing here is
// personal: they're the venue's posters, served to any screen from /api/media.
//
// Every upload is checked and re-encoded with sharp, never stored as sent: a slide becomes a
// JPEG of at most 1920 px, the logo a PNG of at most 800 px (its transparency kept). That drops
// whatever metadata the file carried and anything hidden in it, and an SVG (which could run a
// script) is never accepted.
//
// Files: DATA_DIR/media/slide-<id>.jpg, logo-<id>.png, and media.json (the order and sizes).
// A new id per upload, so a browser may cache an image for good.

import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import type { MediaItem } from "@checkin/shared";

type JsonStore = { read(name: string): Promise<unknown>; write(name: string, value: unknown): Promise<void> };

sharp.cache(false);
sharp.concurrency(1);

export const MAX_SLIDES = 20;
export const MAX_UPLOAD_MB = 15;
const MAX_INPUT_PIXELS = 50_000_000;
const SLIDE_PX = 1920;
const LOGO_PX = 800;
const ACCEPTED = new Set(["jpeg", "png", "webp", "heif", "avif", "gif", "tiff"]);
const MEDIA_FILE = "media.json";
const ID = /^[a-f0-9]{16}$/;

export class UploadError extends Error {}

interface Stored {
  slides: MediaItem[];
  logo: MediaItem | null;
}

// Uploads one at a time: a big image takes memory to decode.
let chain: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

async function encode(input: Buffer, kind: "slide" | "logo"): Promise<{ data: Buffer; width: number; height: number }> {
  let meta: Awaited<ReturnType<ReturnType<typeof sharp>["metadata"]>>;
  try {
    meta = await sharp(input, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  } catch {
    throw new UploadError("That file isn't an image we can read. Use a JPG, PNG or WebP.");
  }
  if (!meta.format || !ACCEPTED.has(meta.format)) throw new UploadError("That file isn't an image we can use. Use a JPG, PNG or WebP.");
  if (!meta.width || !meta.height || meta.width * meta.height > MAX_INPUT_PIXELS) throw new UploadError("That image is far too large.");
  if (meta.width < 32 || meta.height < 32) throw new UploadError("That image is too small.");
  try {
    const px = kind === "slide" ? SLIDE_PX : LOGO_PX;
    let img = sharp(input, { limitInputPixels: MAX_INPUT_PIXELS })
      .rotate()
      .resize({ width: px, height: px, fit: "inside", withoutEnlargement: true })
      .toColourspace("srgb");
    img = kind === "slide" ? img.flatten({ background: "#000000" }).jpeg({ quality: 85, mozjpeg: true }) : img.png({ compressionLevel: 9 });
    const { data, info } = await img.toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  } catch {
    throw new UploadError("That image couldn't be processed. Try another one.");
  }
}

export class MediaStore {
  private state: Stored = { slides: [], logo: null };
  private readonly dir: string;

  constructor(
    dataDir: string,
    private readonly json: JsonStore,
    private readonly now: () => number = Date.now,
  ) {
    this.dir = path.join(dataDir, "media");
  }

  async init(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const raw = (await this.json.read(MEDIA_FILE)) as Partial<Stored> | null;
    const ok = (m: unknown): m is MediaItem => !!m && typeof m === "object" && ID.test(String((m as MediaItem).id));
    this.state = {
      slides: Array.isArray(raw?.slides) ? raw.slides.filter(ok).slice(0, MAX_SLIDES) : [],
      logo: ok(raw?.logo) ? raw.logo : null,
    };
  }

  list(): Stored {
    return { slides: [...this.state.slides], logo: this.state.logo };
  }

  /** The file behind a public URL, or undefined (only ids we keep: no path tricks). */
  file(kind: "slide" | "logo", id: string): string | undefined {
    if (!ID.test(id)) return undefined;
    const known = kind === "slide" ? this.state.slides.some((s) => s.id === id) : this.state.logo?.id === id;
    return known ? this.path(kind, id) : undefined;
  }

  async addSlide(input: Buffer): Promise<MediaItem> {
    if (this.state.slides.length >= MAX_SLIDES) throw new UploadError(`There can be at most ${MAX_SLIDES} slides. Delete one first.`);
    const item = await this.store("slide", input);
    // Checked again: several uploads may have been in flight.
    if (this.state.slides.length >= MAX_SLIDES) {
      await rm(this.path("slide", item.id), { force: true });
      throw new UploadError(`There can be at most ${MAX_SLIDES} slides. Delete one first.`);
    }
    this.state.slides.push(item);
    await this.save();
    return item;
  }

  async removeSlide(id: string): Promise<boolean> {
    const i = this.state.slides.findIndex((s) => s.id === id);
    if (i < 0) return false;
    this.state.slides.splice(i, 1);
    await this.save();
    await rm(this.path("slide", id), { force: true });
    return true;
  }

  /** A new order: the same ids, rearranged. */
  async order(ids: unknown): Promise<boolean> {
    const have = this.state.slides;
    if (!Array.isArray(ids) || ids.length !== have.length || new Set(ids).size !== ids.length) return false;
    const next = ids.map((id) => have.find((s) => s.id === id));
    if (next.some((s) => !s)) return false;
    this.state.slides = next as MediaItem[];
    await this.save();
    return true;
  }

  async setLogo(input: Buffer): Promise<MediaItem> {
    const item = await this.store("logo", input);
    const old = this.state.logo;
    this.state.logo = item;
    await this.save();
    if (old) await rm(this.path("logo", old.id), { force: true });
    return item;
  }

  async removeLogo(): Promise<boolean> {
    const old = this.state.logo;
    if (!old) return false;
    this.state.logo = null;
    await this.save();
    await rm(this.path("logo", old.id), { force: true });
    return true;
  }

  private path(kind: "slide" | "logo", id: string): string {
    return path.join(this.dir, kind === "slide" ? `slide-${id}.jpg` : `logo-${id}.png`);
  }

  private async store(kind: "slide" | "logo", input: Buffer): Promise<MediaItem> {
    const image = await oneAtATime(() => encode(input, kind));
    const id = randomBytes(8).toString("hex");
    const file = this.path(kind, id);
    await writeFile(`${file}.tmp`, image.data);
    await rename(`${file}.tmp`, file);
    return { id, width: image.width, height: image.height, addedAt: new Date(this.now()).toISOString() };
  }

  private save(): Promise<void> {
    return this.json.write(MEDIA_FILE, this.state);
  }

  /** For tests: the stored bytes. */
  read(kind: "slide" | "logo", id: string): Promise<Buffer> {
    return readFile(this.path(kind, id));
  }
}
