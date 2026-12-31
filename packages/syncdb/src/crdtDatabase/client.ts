import type { CRDTDatabase } from "./index.ts";
import type { SyncHealth } from "./syncRunner.ts";

type Database = CRDTDatabase<any, any>;
type Selection<D> = {
  key: string;
  abort: AbortController;
  opened: Promise<D>;
  database?: D;
  stop?: () => void;
};

/** One active persisted replica. Selection retires handles, never the data stored beneath them. */
export class DatabaseClient<D extends Database> {
  private selected: Selection<D> | undefined;
  private closed = false;
  private readonly operations = new Set<DatabaseClient<D>>();
  private readonly blocks = new Map<string, SyncHealth>();
  private readonly listeners = new Map<string, Set<(health: SyncHealth | undefined) => void>>();

  select(key: null): Promise<null>;
  select(key: string, build: (signal: AbortSignal) => D | Promise<D>): Promise<D>;
  /** Reuse the active selection; concurrent opens share readiness and failures are retryable. */
  select(
    key: string | null, build?: (signal: AbortSignal) => D | Promise<D>,
  ): Promise<D | null> {
    if (this.closed) { return Promise.reject(new Error("Database client closed")); }
    if (key !== null && this.selected?.key === key) { return this.selected.opened; }
    this.retire();
    if (key === null) { return Promise.resolve(null); }
    const abort = new AbortController();
    const entry: Selection<D> = { key, abort, opened: undefined! };
    this.selected = entry;
    // Install ownership before starting an asynchronous app factory or storage open.
    const opening = Promise.resolve().then(() => this.open(entry, build!));
    // Retiring a selection releases callers even if its factory or IndexedDB open is still held.
    const cancelled = new Promise<never>((_resolve, reject) => {
      abort.signal.addEventListener("abort", () => reject(abort.signal.reason),
        { once: true });
    });
    entry.opened = Promise.race([opening, cancelled]);
    return entry.opened;
  }

  /** Bind a freshly built handle to its selected lifetime before enabling background effects. */
  private async open(
    entry: Selection<D>, build: (signal: AbortSignal) => D | Promise<D>,
  ): Promise<D> {
    try {
      entry.abort.signal.throwIfAborted();
      const database = await build(entry.abort.signal);
      if (entry.abort.signal.aborted) { await database.close(); }
      entry.abort.signal.throwIfAborted();
      entry.database = database;
      await database.open();
      entry.abort.signal.throwIfAborted();
      // Retain terminal denial across workspace switches, without retaining inactive handles.
      entry.stop = database.observeStatus((status) => {
        if (this.selected !== entry) { return; }
        if (status.storage === "closed") { this.retire(); return; }
        if (status.sync?.outcome?.kind === "blocked") { this.blocks.set(entry.key, status.sync); }
        this.changed(entry.key);
      });
      const outcome = this.blocks.get(entry.key)?.outcome;
      database.startSync(outcome?.kind === "blocked" ? outcome : undefined);
      entry.abort.signal.throwIfAborted();
      return database;
    } catch (error) {
      if (this.selected === entry) { this.retire(error); }
      throw error;
    }
  }

  /** Invalidate synchronously so old credentials, opens and uploads cannot outlive selection. */
  private retire(reason: unknown = new Error("Database selection changed")): void {
    const entry = this.selected;
    this.selected = undefined;
    if (!entry) { return; }
    entry.abort.abort(reason);
    entry.stop?.();
    // Database close invalidates immediately and a late factory result is closed in open().
    void entry.database?.close().catch((error) => console.warn("Could not close replica", error));
    this.changed(entry.key);
  }

  /** Read selected health or a retained terminal block without opening or restarting a replica. */
  syncHealth(key: string): SyncHealth | undefined {
    return (this.selected?.key === key ? this.selected.database?.status.sync : undefined)
      ?? this.blocks.get(key);
  }

  /** Observe one persisted identity; consumers do not need their own status registry. */
  observeSync(key: string, listener: (health: SyncHealth | undefined) => void): () => void {
    const listeners = this.listeners.get(key) ?? new Set();
    this.listeners.set(key, listeners);
    listeners.add(listener);
    listener(this.syncHealth(key));
    // Dispose only this observation, leaving the selected database alive for other pages.
    return () => {
      listeners.delete(listener);
      if (!listeners.size) { this.listeners.delete(key); }
    };
  }

  /** Clear only the denial captured before app verification; other failures stay blocked. */
  resumeSync(key: string, observed: SyncHealth | undefined): void {
    const health = this.syncHealth(key);
    if (observed?.outcome?.kind !== "blocked" || observed.outcome.reason !== "accessDenied" ||
        health?.outcome !== observed.outcome) { return; }
    this.blocks.delete(key);
    if (this.selected?.key === key) { this.selected.database?.resumeSync(observed); }
    this.changed(key);
  }

  /** Borrow a destination for one explicit operation without replacing the visible workspace. */
  async withDatabase<T>(key: string, build: (signal: AbortSignal) => D | Promise<D>,
    operation: (database: D) => Promise<T>): Promise<T> {
    if (this.closed) { throw new Error("Database client closed"); }
    if (this.selected?.key === key) { return operation(await this.selected.opened); }
    const temporary = new DatabaseClient<D>();
    const block = this.blocks.get(key);
    if (block) { temporary.blocks.set(key, block); }
    this.operations.add(temporary);
    // A temporary destination's denial must also prevent a later workspace selection from retrying.
    const stop = temporary.observeSync(key, (health) => {
      if (health?.outcome?.kind === "blocked") { this.blocks.set(key, health); }
    });
    try { return await operation(await temporary.select(key, build)); }
    finally { stop(); temporary.close(); this.operations.delete(temporary); }
  }

  /** Deliver scoped health without allowing a UI listener to interrupt ownership changes. */
  private changed(key: string): void {
    for (const listener of this.listeners.get(key) ?? []) {
      try { listener(this.syncHealth(key)); } catch (error) { console.error(error); }
    }
  }

  /** End an account lifetime, releasing effects, blocks and observers but preserving disk. */
  close(): void {
    this.closed = true;
    for (const operation of this.operations) { operation.close(); }
    this.operations.clear();
    this.blocks.clear();
    this.retire();
    this.listeners.clear();
  }
}
