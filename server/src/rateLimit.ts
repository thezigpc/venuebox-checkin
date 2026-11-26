// A small in-memory limiter: at most `max` hits per key in a rolling window.

export class WindowLimiter {
  private hits = new Map<string, number[]>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Hits for the key inside the window. */
  count(key: string, windowMs: number): number {
    const from = this.now() - windowMs;
    const list = (this.hits.get(key) ?? []).filter((t) => t > from);
    if (list.length) this.hits.set(key, list);
    else this.hits.delete(key);
    return list.length;
  }

  record(key: string): void {
    const list = this.hits.get(key) ?? [];
    list.push(this.now());
    this.hits.set(key, list);
  }

  /** Records a hit unless the key is at its limit; false means "refuse". */
  take(key: string, max: number, windowMs: number): boolean {
    if (this.count(key, windowMs) >= max) return false;
    this.record(key);
    return true;
  }

  prune(windowMs: number): void {
    for (const key of [...this.hits.keys()]) this.count(key, windowMs);
  }

  clear(): void {
    this.hits.clear();
  }
}
