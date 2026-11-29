// Visits: who checked in and when. One line per visit in DATA_DIR/visits.log
// ("<epoch ms>,<member id>,<visit number>"), appended on each check-in, so a busy night never
// rewrites a year of history. The file is rewritten (atomically) only when visits are removed:
// retention, or deleting a member.

import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export interface Visit {
  memberId: string;
  /** Epoch ms. */
  at: number;
  /** Which visit this was for the member (1 = first). */
  n: number;
}

const LINE = /^(\d{10,16}),([a-f0-9]{16}),(\d{1,9})$/;
const line = (v: Visit) => `${v.at},${v.memberId},${v.n}\n`;

export class VisitLog {
  private readonly file: string;
  private visits: Visit[] = [];
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly dataDir: string) {
    this.file = path.join(dataDir, "visits.log");
  }

  async init(): Promise<void> {
    await mkdir(this.dataDir, { recursive: true });
    const text = await readFile(this.file, "utf8").catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") return "";
      throw err;
    });
    const rows = text.split("\n").filter(Boolean);
    this.visits = [];
    for (const row of rows) {
      const m = LINE.exec(row.trim());
      if (m) this.visits.push({ at: Number(m[1]), memberId: m[2], n: Number(m[3]) });
    }
    this.visits.sort((a, b) => a.at - b.at);
    // A half-written or damaged line (a power cut mid-append): tidy the file.
    if (this.visits.length !== rows.length) await this.rewrite();
  }

  /** File work runs one at a time, in order. */
  private run(fn: () => Promise<void>): Promise<void> {
    const next = this.queue.then(fn);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private rewrite(): Promise<void> {
    return this.run(async () => {
      const tmp = `${this.file}.${process.pid}.tmp`;
      await writeFile(tmp, this.visits.map(line).join(""));
      await rename(tmp, this.file);
    });
  }

  async add(v: Visit): Promise<void> {
    this.visits.push(v);
    await this.run(() => appendFile(this.file, line(v)));
  }

  /** Visits at or after `from`, oldest first. */
  since(from: number): Visit[] {
    return this.visits.filter((v) => v.at >= from);
  }

  count(): number {
    return this.visits.length;
  }

  /** One member's latest visits, newest first. */
  ofMember(memberId: string, limit: number): Visit[] {
    const out: Visit[] = [];
    for (let i = this.visits.length - 1; i >= 0 && out.length < limit; i--) if (this.visits[i].memberId === memberId) out.push(this.visits[i]);
    return out;
  }

  /** Deletes a member's visits; returns how many. */
  async removeMember(memberId: string): Promise<number> {
    const before = this.visits.length;
    this.visits = this.visits.filter((v) => v.memberId !== memberId);
    const gone = before - this.visits.length;
    if (gone) await this.rewrite();
    return gone;
  }

  /** Members whose ids changed when they moved to the box (old id → new id). */
  async remap(ids: ReadonlyMap<string, string>): Promise<void> {
    let changed = false;
    for (const v of this.visits) {
      const to = ids.get(v.memberId);
      if (to && to !== v.memberId) {
        v.memberId = to;
        changed = true;
      }
    }
    if (changed) await this.rewrite();
  }

  /** Deletes visits older than `cutoff` (retention); returns how many. */
  async prune(cutoff: number): Promise<number> {
    const before = this.visits.length;
    this.visits = this.visits.filter((v) => v.at >= cutoff);
    const gone = before - this.visits.length;
    if (gone) await this.rewrite();
    return gone;
  }
}
