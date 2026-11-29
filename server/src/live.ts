// What just happened, for the counter screen: check-ins and member changes, by member id only
// (never a number or a name). Kept in memory, the last 200; a restart starts a new `run`.
//
// The page asks "anything after #N?" and the answer waits up to `waitMs` for something new
// (long polling): plain requests, so it works through the box's gateway with nothing to set up.

import { randomBytes } from "node:crypto";
import type { LiveEvent, LiveFeed as Feed } from "@checkin/shared";

const KEEP = 200;

export class LiveFeed {
  readonly run = randomBytes(6).toString("hex");
  private seq = 0;
  private events: LiveEvent[] = [];
  private waiters = new Set<() => void>();

  constructor(private readonly now: () => number = Date.now) {}

  push(e: Omit<LiveEvent, "seq" | "at">): void {
    this.events.push({ ...e, seq: ++this.seq, at: new Date(this.now()).toISOString() });
    if (this.events.length > KEEP) this.events.splice(0, this.events.length - KEEP);
    const wake = [...this.waiters];
    this.waiters.clear();
    for (const w of wake) w();
  }

  /**
   * Events after `after` from this `run`. A different run (the server restarted), or a number
   * from the future, answers at once with no events: the page takes `seq` as its new start.
   */
  async next(run: string, after: number, waitMs: number, gone: AbortSignal): Promise<Feed> {
    const answer = (events: LiveEvent[]): Feed => ({ run: this.run, seq: this.seq, events });
    if (run !== this.run || !Number.isInteger(after) || after < 0 || after > this.seq) return answer([]);
    const ready = () => this.events.filter((e) => e.seq > after);
    if (ready().length || waitMs <= 0) return answer(ready());
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.waiters.delete(done);
        gone.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, waitMs);
      this.waiters.add(done);
      gone.addEventListener("abort", done);
    });
    return answer(ready());
  }

  /** Lets every waiting page go (shutting down). */
  close(): void {
    const wake = [...this.waiters];
    this.waiters.clear();
    for (const w of wake) w();
  }
}
