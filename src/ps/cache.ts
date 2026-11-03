/** Small TTL cache with in-flight de-duplication. Errors are never cached. */
export class TtlCache {
  private readonly entries = new Map<string, { at: number; ttl: number; value: unknown }>();
  private readonly inflight = new Map<string, Promise<unknown>>();

  constructor(private readonly defaultTtlMs: number) {}

  static key(...parts: unknown[]): string {
    return JSON.stringify(parts);
  }

  async wrap<T>(key: string, fn: () => Promise<T>, ttlMs = this.defaultTtlMs): Promise<T> {
    if (ttlMs <= 0) return fn();
    const hit = this.entries.get(key);
    if (hit && Date.now() - hit.at < hit.ttl) return hit.value as T;
    const pending = this.inflight.get(key);
    if (pending) return pending as Promise<T>;
    const p = fn()
      .then((value) => {
        this.entries.set(key, { at: Date.now(), ttl: ttlMs, value });
        return value;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  clear(): void {
    this.entries.clear();
  }
}
