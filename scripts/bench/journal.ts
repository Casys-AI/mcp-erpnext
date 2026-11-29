/**
 * Append-only journal with a monotonic sequence and a bounded size. `wait`
 * lets a reader block until something newer than its cursor exists, so an agent
 * waits on an event instead of sleeping.
 */
export interface Entry {
  seq: number;
}

export class Journal<T extends Entry> {
  #items: T[] = [];
  #last = 0;
  #waiters = new Set<() => void>();
  readonly #max: number;

  constructor(max = 2000) {
    this.#max = max;
  }

  /** Store the entry under the next sequence number. */
  push(fields: Omit<T, "seq">): T {
    const entry = { ...fields, seq: ++this.#last } as T;
    this.#items.push(entry);
    if (this.#items.length > this.#max) {
      this.#items.splice(0, this.#items.length - this.#max);
    }
    for (const wake of [...this.#waiters]) wake();
    return entry;
  }

  /** Entries newer than `cursor`; their `seq` is the next cursor. */
  since(cursor = 0): T[] {
    return this.#items.filter((item) => item.seq > cursor);
  }

  get last(): number {
    return this.#last;
  }

  /** Drop the entries; the sequence keeps counting so old cursors stay valid. */
  clear(): void {
    this.#items = [];
    for (const wake of [...this.#waiters]) wake();
  }

  /** Resolve when an entry newer than `cursor` exists or `timeoutMs` passed. */
  async wait(cursor: number, timeoutMs: number): Promise<T[]> {
    if (timeoutMs > 0 && this.since(cursor).length === 0) {
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          this.#waiters.delete(done);
          resolve();
        };
        const timer = setTimeout(done, timeoutMs);
        this.#waiters.add(done);
      });
    }
    return this.since(cursor);
  }
}
