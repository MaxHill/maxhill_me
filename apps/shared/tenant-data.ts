/** App data policy, deliberately outside SyncDB. */
import type { CRDTDatabase, MutationReceipt, RawRow } from "../../packages/syncdb/src/index.ts";
import { SyncOwner, type SyncHealth, type SyncOutcome } from "./sync-owner";
export type { SyncHealth, SyncOutcome } from "./sync-owner";

export type AppAuth = {
  getStoredUserID(): string | null | Promise<string | null>;
  getToken(options?: { forceRefresh?: boolean }): Promise<string | null>;
  onAuthChange(listener: (authenticated: boolean) => void): () => void;
};
export type Tenant = { id: string; name: string; role: string };
export type Scope = { userId: string; tenantId: string };
type Database = CRDTDatabase<any, any>;
type CachedDatabase<D> = {
  opened: Promise<D>;
  state:
    | { kind: "opening" }
    | { kind: "ready"; database: D; sync: SyncOwner | null }
    | { kind: "closing" }
    | { kind: "closed" }
    | { kind: "failed" };
};

export function tenantInPath(path = location.pathname): string | undefined {
  const match = /^\/t\/([^/]+)(?:\/|$)/.exec(path);
  return match ? decodeURIComponent(match[1]!) : undefined;
}
export function contentPath(path: string): string {
  return path.replace(/^\/t\/[^/]+(?=\/|$)/, "").replace(/^\/local(?=\/|$)/, "") || "/";
}
export function scopedPath(path: string): string {
  if (/^\/(?:t\/|local(?:\/|$)|callback(?:\/|$))/.test(path)) {
    return path;
  }
  const tenant = tenantInPath();
  const prefix = tenant
    ? `/t/${encodeURIComponent(tenant)}`
    : location.pathname.startsWith("/local")
      ? "/local"
      : "";
  return prefix + (path === "/" ? "" : path) || "/";
}

export function rememberReturnPath(): void {
  sessionStorage.setItem(
    "tenant-return-path",
    location.pathname + location.search + location.hash,
  );
}
export function takeReturnPath(): string {
  const path = sessionStorage.getItem("tenant-return-path") ?? "/";
  sessionStorage.removeItem("tenant-return-path");
  return path.startsWith("/") &&
    !path.startsWith("//") &&
    new URL(path, location.origin).origin === location.origin
    ? path
    : "/";
}

/** Also fixes hrefs rendered asynchronously by existing light-DOM pages. */
export function installScopedLinks(root: HTMLElement): void {
  const update = () => {
    for (const link of root.querySelectorAll<HTMLElement>("[href]")) {
      const path = link.getAttribute("href")!;
      if (path.startsWith("/") && !path.startsWith("//")) {
        const scoped = scopedPath(path);
        if (scoped !== path) {
          link.setAttribute("href", scoped);
        }
      }
    }
  };
  new MutationObserver(update).observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["href"],
  });
  update();
}

export async function listTenants(auth: AppAuth, issuer: string): Promise<Tenant[]> {
  const request = async (refresh = false) => {
    const token = await auth.getToken({ forceRefresh: refresh });
    if (!token) {
      throw new Error("Sign in to choose a tenant");
    }
    return fetch(`${issuer}/me/roles`, {
      cache: "no-store",
      headers: { Authorization: `Bearer ${token}` },
    });
  };
  let response = await request();
  if (response.status === 401) {
    response = await request(true);
  }
  if (!response.ok) {
    throw new Error(`Could not load tenants (${response.status}); local work is safe`);
  }
  const rows: unknown = await response.json();
  if (
    !Array.isArray(rows) ||
    rows.some(
      (r) =>
        !r ||
        typeof r.tenant_id !== "string" ||
        typeof r.name !== "string" ||
        typeof r.role !== "string",
    )
  ) {
    throw new Error("Invalid tenant list");
  }
  return rows.map((r) => ({ id: r.tenant_id, name: r.name, role: r.role }));
}

export class TenantData<D extends Database> {
  private readonly databases = new Map<string, CachedDatabase<D>>();
  private readonly listeners = new Map<string, Set<(health: SyncHealth | undefined) => void>>();
  private guest: CachedDatabase<D> | undefined;
  private generation = 0;

  /** Own this app's replica cache and retire account-bound handles on auth changes. */
  constructor(
    private readonly options: {
      auth: AppAuth;
      dbName: string;
      guest: () => Promise<D>;
      build: (
        name: string,
        scope: Scope,
        headers: () => Promise<Record<string, string>>,
      ) => Promise<D>;
      subscribe?: (db: D, scope: Scope, sync: () => void, denied: () => void) => () => void;
      eligible: readonly string[];
      copySnapshot?: (snapshot: Record<string, RawRow[]>, sourceId: string) =>
        Record<string, RawRow[]>;
    },
  ) {
    // Invalidate pending account work before stopping effects; keep the separate guest copy intact.
    options.auth.onAuthChange(() => {
      this.generation++;
      const entries = [...this.databases.entries()];
      this.databases.clear();
      for (const [key, entry] of entries) {
        this.close(entry);
        this.changed(key);
      }
    });
  }

  /** Share the guest open attempt, evicting failures so unavailable storage can recover. */
  getLocal(): Promise<D> {
    return (this.guest ??= this.open()).opened;
  }

  async hasLocalWork(): Promise<boolean> {
    if (!this.options.eligible.length) {
      return false;
    }
    const source = await this.getLocal();
    const snapshot = await source.snapshot(this.options.eligible);
    return Object.values(snapshot).some((objects) => objects.length > 0);
  }

  /** Resolve the URL-selected replica without treating the guest copy as a signed-in workspace. */
  async get(tenantId = tenantInPath()): Promise<D> {
    if (!tenantId) {
      return this.getLocal();
    } // App URL selection, never an SDK default.
    return (await this.tenant(tenantId)).database;
  }

  /** Share one account-and-tenant entry, rejecting reads or opens superseded by auth changes. */
  private async tenant(tenantId: string) {
    const generation = this.generation;
    const userId = await this.options.auth.getStoredUserID();
    this.assertCurrent(generation);
    if (!userId) {
      throw new Error("Sign in to open this tenant; local work remains separate");
    }
    const scope = { userId, tenantId };
    const key = this.key(scope);
    let entry = this.databases.get(key);
    if (!entry) {
      entry = this.open(scope);
      this.databases.set(key, entry);
    }
    await entry.opened;
    this.assertCurrent(generation);
    if (entry.state.kind !== "ready") { throw new Error("Account changed"); }
    return entry.state;
  }

  /** Preserve the existing replica names while isolating each user's tenant and database scope. */
  private key(scope: Scope): string {
    return `${scope.userId}:${scope.tenantId}:${this.options.dbName}`;
  }

  /** Read one scope's current health without opening data or restarting a blocked sync owner. */
  syncHealth(scope: Scope): SyncHealth | undefined {
    const entry = this.databases.get(this.key(scope));
    return entry?.state.kind === "ready" ? entry.state.sync?.health : undefined;
  }

  /** Observe one scope immediately and return a disposer for route-owned notices. */
  observeSync(scope: Scope, listener: (health: SyncHealth | undefined) => void): () => void {
    const key = this.key(scope);
    const listeners = this.listeners.get(key) ?? new Set();
    this.listeners.set(key, listeners);
    listeners.add(listener);
    listener(this.syncHealth(scope));
    // Remove this route's listener and release the scope's set when no observers remain.
    return () => {
      listeners.delete(listener);
      if (!listeners.size) { this.listeners.delete(key); }
    };
  }

  /** Resume only the denial a lookup observed, so old membership cannot undo a newer block. */
  resumeSync(scope: Scope, observed: SyncHealth | undefined): void {
    const entry = this.databases.get(this.key(scope));
    if (entry?.state.kind === "ready" && observed?.outcome?.kind === "blocked" &&
      entry.state.sync?.health.outcome === observed.outcome) {
      entry.state.sync?.resume();
    }
  }

  /** Schedule explicit uploads with background sync so transfers cannot start concurrent runs. */
  async requestSync(tenantId: string): Promise<SyncOutcome> {
    const { sync } = await this.tenant(tenantId);
    return sync!.request();
  }

  /** Notify only matching scope observers, including when auth removes their cached replica. */
  private changed(key: string): void {
    const entry = this.databases.get(key);
    const health = entry?.state.kind === "ready" ? entry.state.sync?.health : undefined;
    for (const listener of this.listeners.get(key) ?? []) { listener(health); }
  }

  /** Reject stale async work before it can publish or confirm changes for a superseded account. */
  private assertCurrent(generation: number): void {
    if (generation !== this.generation) { throw new Error("Account changed"); }
  }

  /** Track opening, attach one tenant sync owner at readiness, and evict failures for retry. */
  private open(scope?: Scope): CachedDatabase<D> {
    const generation = this.generation;
    const entry: CachedDatabase<D> = {
      state: { kind: "opening" },
      // Defer until the entry is cached, then close late handles instead of activating them.
      opened: Promise.resolve().then(async () => {
        // Recheck identity after fetching credentials so a retired handle cannot send them.
        const database = await (scope ? this.options.build(this.key(scope), scope, async () => {
          const token = await this.options.auth.getToken();
          const userId = await this.options.auth.getStoredUserID();
          this.assertCurrent(generation);
          if (!token || userId !== scope.userId) { throw new Error("Account changed"); }
          return { Authorization: `Bearer ${token}` };
        }) : this.options.guest());
        if (scope && generation !== this.generation) {
          await database.close();
          throw new Error("Account changed");
        }
        const sync = scope ? new SyncOwner({
          // Keep transport unchanged while making this owner its sole app-level scheduler.
          sync: () => database.sync(),
          // Bind every wake-up source to the same replica and return their joint cleanup.
          connect: (wake, denied) => this.connect(database, scope, wake, denied),
          // Publish health only to observers of this replica's scope.
          changed: () => this.changed(this.key(scope)),
        }) : null;
        entry.state = { kind: "ready", database, sync };
        sync?.start();
        return database;
      })
      // Evict this failure only if it still owns the slot, preserving newer open attempts.
      .catch((error) => {
        this.close(entry);
        entry.state = { kind: "failed" };
        if (scope && this.databases.get(this.key(scope)) === entry) {
          this.databases.delete(this.key(scope));
          this.changed(this.key(scope));
        } else if (!scope && this.guest === entry) { this.guest = undefined; }
        throw error;
      }),
    };
    return entry;
  }

  /** Stop effects before closing a retired handle; report close failures without deleting data. */
  private close(entry: CachedDatabase<D>): void {
    const { state } = entry;
    entry.state = { kind: "closing" };
    if (state.kind === "ready") {
      state.sync?.stop();
      void state.database.close()
        // Report cleanup failures without leaving an unhandled rejection from an auth listener.
        .catch((error) => {
          console.warn("Could not close retired replica", error);
        })
        // Finish retirement even if closing fails; the handle must never become usable again.
        .finally(() => { entry.state = { kind: "closed" }; });
    } else {
      entry.state = { kind: "closed" };
    }
  }

  /** Attach local, timer, online and optional upstream wake-ups with paired teardown. */
  private connect(database: D, scope: Scope, wake: () => void, denied: () => void): () => void {
    const unsubscribe = database.subscribe(wake, "local");
    const timer = window.setInterval(wake, 60_000);
    window.addEventListener("online", wake);
    let subscription: (() => void) | undefined;
    // Release all effects together on stop or partial setup failure to prevent orphaned wake-ups.
    const cleanup = () => {
      unsubscribe();
      clearInterval(timer);
      window.removeEventListener("online", wake);
      subscription?.();
    };
    try {
      subscription = this.options.subscribe?.(database, scope, wake, denied);
      return cleanup;
    } catch (error) {
      cleanup();
      throw error;
    }
  }

  /** Preserve the pending snapshot across retries so later source edits cannot change the copy. */
  private async captureAttempt(source: D, attemptKey: string, generation: number) {
    // One source readonly transaction finishes before destination work starts.
    const captured = await source.snapshot(this.options.eligible);
    const bytes = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(JSON.stringify(captured)),
    );
    const capturedId = Array.from(new Uint8Array(bytes), (x) =>
      x.toString(16).padStart(2, "0"),
    ).join("");
    type Attempt = { snapshot: typeof captured; snapshotId: string; confirmed: boolean };
    // A retry after later source edits still uses the original unconfirmed
    // snapshot. The source transaction ends before destination transactions.
    // Reuse or record the attempt atomically, rejecting writes from a superseded account.
    return source.write(async (tx) => {
      this.assertCurrent(generation);
      const previous = await tx.local.get<Attempt>(attemptKey);
      if (previous && !previous.confirmed) {
        return previous;
      }
      const next = { snapshot: captured, snapshotId: capturedId, confirmed: false };
      await tx.local.set(attemptKey, next);
      this.assertCurrent(generation);
      return next;
    });
  }

  /** Copy eligible guest objects once; confirm only an owner-run upload covering their receipt. */
  async addLocalWork(tenantId: string): Promise<string> {
    const generation = this.generation;
    const userId = await this.options.auth.getStoredUserID();
    this.assertCurrent(generation);
    if (!userId) { throw new Error("Sign in before choosing a destination"); }
    const source = await this.getLocal();
    this.assertCurrent(generation);
    const attemptKey = `attempt:${userId}:${tenantId}:${this.options.dbName}`;
    const attempt = await this.captureAttempt(source, attemptKey, generation);
    if ((await this.options.auth.getStoredUserID()) !== userId) {
      throw new Error("Account changed");
    }
    this.assertCurrent(generation);
    const { snapshot, snapshotId } = attempt;
    const destination = await this.get(tenantId);
    this.assertCurrent(generation);
    const key = `transfer:${source.clientId}:${snapshotId}`;
    // Store objects and their receipt together so retries cannot overwrite later tenant edits.
    const through = await destination.write(async (tx) => {
      this.assertCurrent(generation);
      const existing = await tx.local.get<{ through: MutationReceipt | null }>(key);
      if (existing) {
        return existing.through;
      }
      let lastWrite: MutationReceipt | null = null;
      const copied = this.options.copySnapshot?.(snapshot, source.clientId) ?? snapshot;
      for (const [table, objects] of Object.entries(copied)) {
        for (const object of objects) {
          this.assertCurrent(generation);
          lastWrite = await tx.table(table).set(object._key, object);
        }
      }
      await tx.local.set(key, { through: lastWrite, snapshotId });
      this.assertCurrent(generation);
      return lastWrite;
    });
    // Confirm this source attempt only; account changes and newer attempts must not inherit it.
    const confirm = () => source.write(
      // Recheck freshness inside the source transaction before committing its local-only marker.
      async (tx) => {
        this.assertCurrent(generation);
        const current = await tx.local.get<typeof attempt>(attemptKey);
        if (current?.snapshotId !== snapshotId) { throw new Error("Transfer changed; retry"); }
        await tx.local.set(attemptKey, { ...current, confirmed: true });
        this.assertCurrent(generation);
      },
    );
    if (!through) {
      await confirm();
      this.assertCurrent(generation);
      return "No local work to add. The local copy is unchanged.";
    }
    const outcome = await this.requestSync(tenantId);
    this.assertCurrent(generation);
    if (outcome.kind !== "success") {
      throw new Error(outcome.kind === "stopped" ? "Account changed" : outcome.message);
    }
    const { acknowledgement } = outcome;
    if (
      acknowledgement.clientId !== through.clientId ||
      acknowledgement.lastMutationID < through.mutationID
    ) {
      return "Added on this device; waiting for upload confirmation. Local work is retained.";
    }
    await confirm();
    this.assertCurrent(generation);
    return "Local work uploaded. The original local copy is retained.";
  }

  async discardLocalWork(): Promise<void> {
    const db = await this.getLocal();
    const snapshot = await db.snapshot(this.options.eligible);
    await db.write(async (tx) => {
      for (const [table, objects] of Object.entries(snapshot)) {
        for (const object of objects) {
          await tx.table(table).delete(object._key);
        }
      }
    });
  }
}
