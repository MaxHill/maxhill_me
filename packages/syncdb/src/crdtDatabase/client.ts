import type { CRDTDatabase } from "./index.ts";
import type { SyncHealth } from "./syncRunner.ts";

type Database = CRDTDatabase<any, any>;
type Entry<D> = {
  abort: AbortController;
  opened: Promise<D>;
  database?: D;
  stop?: () => void;
};

/** An account's open storage handles; opening another key never changes background sync demand. */
export class DatabaseClient<D extends Database> {
  private readonly entries = new Map<string, Entry<D>>();
  private closed = false;
  private readonly blocks = new Map<string, SyncHealth>();
  private readonly listeners = new Map<string, Set<(health: SyncHealth | undefined) => void>>();

  /** Share same-key readiness and retain other handles; failed opens remain retryable. */
  open(key: string, build: (signal: AbortSignal) => D | Promise<D>): Promise<D> {
    if (this.closed) { return Promise.reject(new Error("Database client closed")); }
    const existing = this.entries.get(key);
    if (existing) { return existing.opened; }
    const abort = new AbortController();
    const entry: Entry<D> = { abort, opened: undefined! };
    this.entries.set(key, entry);
    const opening = Promise.resolve().then(() => this.openStorage(key, entry, build));
    // Account shutdown releases callers even when an app factory ignores cancellation.
    const cancelled = new Promise<never>((_resolve, reject) => {
      abort.signal.addEventListener("abort", () => reject(abort.signal.reason), { once: true });
    });
    entry.opened = Promise.race([opening, cancelled]);
    return entry.opened;
  }

  /** Own storage readiness and health observations without acquiring a background lease. */
  private async openStorage(key: string, entry: Entry<D>,
    build: (signal: AbortSignal) => D | Promise<D>): Promise<D> {
    try {
      entry.abort.signal.throwIfAborted();
      const database = await build(entry.abort.signal);
      if (entry.abort.signal.aborted) { await database.close(); }
      entry.abort.signal.throwIfAborted();
      entry.database = database;
      await database.open();
      entry.abort.signal.throwIfAborted();
      const outcome = this.blocks.get(key)?.outcome;
      if (outcome?.kind === "blocked") { database.restoreSyncBlock(outcome); }
      entry.stop = database.observeStatus((status) => {
        if (this.entries.get(key) !== entry) { return; }
        if (status.sync?.outcome?.kind === "blocked") { this.blocks.set(key, status.sync); }
        if (status.storage === "closed") { this.retire(key); return; }
        this.changed(key);
      });
      return database;
    } catch (error) {
      if (this.entries.get(key) === entry) { this.retire(key, error); }
      throw error;
    }
  }

  /** Evict one failed or browser-closed handle without disturbing other opened workspaces. */
  private retire(key: string, reason: unknown = new Error("Database client closed")): void {
    const entry = this.entries.get(key);
    this.entries.delete(key);
    if (!entry) { return; }
    entry.abort.abort(reason);
    entry.stop?.();
    void entry.database?.close().catch((error) => console.warn("Could not close replica", error));
    this.changed(key);
  }

  /** Read health without opening storage or acquiring background demand. */
  syncHealth(key: string): SyncHealth | undefined {
    return this.entries.get(key)?.database?.status.sync ?? this.blocks.get(key);
  }

  /** Observe one persisted identity, independently of route or storage acquisition. */
  observeSync(key: string, listener: (health: SyncHealth | undefined) => void): () => void {
    const listeners = this.listeners.get(key) ?? new Set();
    this.listeners.set(key, listeners);
    listeners.add(listener);
    listener(this.syncHealth(key));
    // Disposing an observation changes neither storage ownership nor sync demand.
    return () => {
      listeners.delete(listener);
      if (!listeners.size) { this.listeners.delete(key); }
    };
  }

  /** Resume only the exact access denial verified by the application. */
  resumeSync(key: string, observed: SyncHealth | undefined): void {
    const health = this.syncHealth(key);
    if (observed?.outcome?.kind !== "blocked" || observed.outcome.reason !== "accessDenied" ||
        health?.outcome !== observed.outcome) { return; }
    this.blocks.delete(key);
    this.entries.get(key)?.database?.resumeSync(observed);
    this.changed(key);
  }

  /** Keep observer failures outside storage and account cleanup. */
  private changed(key: string): void {
    for (const listener of this.listeners.get(key) ?? []) {
      try { listener(this.syncHealth(key)); } catch (error) { console.error(error); }
    }
  }

  /** End this account's handles and leases, retaining every persisted database. */
  close(): void {
    this.closed = true;
    for (const key of this.entries.keys()) { this.retire(key); }
    this.blocks.clear();
    this.listeners.clear();
  }
}
