/** App data policy, deliberately outside SyncDB. */
import { DatabaseClient, type CRDTDatabase, type MutationReceipt, type RawRow,
  type SyncHealth, type SyncOutcome } from "../../packages/syncdb/src/index.ts";
export type { SyncHealth, SyncOutcome } from "../../packages/syncdb/src/index.ts";

export type AppAuth = {
  getStoredUserID(): string | null | Promise<string | null>;
  getToken(options?: { forceRefresh?: boolean }): Promise<string | null>;
  onAuthChange(listener: (authenticated: boolean) => void): () => void;
};
export type Tenant = { id: string; name: string; role: string };
export type Scope = { userId: string; tenantId: string };
type Database = CRDTDatabase<any, any>;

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
  private client = new DatabaseClient<D>();
  private readonly source = new DatabaseClient<D>();
  private generation = 0;
  private requestedTenant: string | undefined;
  private selectionVersion = 0;

  /** Translate app policy into library-owned selections; guest work stays separate. */
  constructor(
    private readonly options: {
      auth: AppAuth;
      dbName: string;
      guest: () => Promise<D>;
      build: (
        name: string,
        scope: Scope,
        headers: () => Promise<Record<string, string>>,
      ) => D | Promise<D>;
      eligible: readonly string[];
      copySnapshot?: (snapshot: Record<string, RawRow[]>, sourceId: string) =>
        Record<string, RawRow[]>;
    },
  ) {
    // Invalidate pending account work before stopping effects; keep the separate guest copy intact.
    options.auth.onAuthChange(() => {
      this.generation++;
      this.selectionVersion++;
      this.requestedTenant = undefined;
      this.client.close();
      this.client = new DatabaseClient<D>();
    });
  }

  /** Share the guest open attempt, evicting failures so unavailable storage can recover. */
  getLocal(): Promise<D> {
    return this.source.select("guest", this.options.guest);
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
    const changed = tenantId !== this.requestedTenant;
    if (changed) {
      this.requestedTenant = tenantId;
      this.selectionVersion++;
    }
    const version = this.selectionVersion;
    const generation = this.generation;
    if (changed) { await this.client.select(null); }
    this.assertCurrent(generation);
    if (version !== this.selectionVersion) { throw new Error("Workspace changed"); }
    if (!tenantId) {
      return this.getLocal();
    } // App URL selection, never an SDK default.
    const { client, key, build } = await this.selection(tenantId);
    this.assertCurrent(generation);
    if (version !== this.selectionVersion) { throw new Error("Workspace changed"); }
    return client.select(key, build);
  }

  /** Bind credentials and persisted naming to the account that requested this destination. */
  private async selection(tenantId: string) {
    const generation = this.generation;
    const client = this.client;
    const userId = await this.options.auth.getStoredUserID();
    this.assertCurrent(generation);
    if (!userId) {
      throw new Error("Sign in to open this tenant; local work remains separate");
    }
    const scope = { userId, tenantId };
    const key = this.key(scope);
    // The library aborts this binding on replacement, even if credential acquisition finishes late.
    const build = (signal: AbortSignal) => this.options.build(key, scope, async () => {
      const token = await this.options.auth.getToken();
      const currentUser = await this.options.auth.getStoredUserID();
      signal.throwIfAborted();
      this.assertCurrent(generation);
      if (!token || currentUser !== userId) { throw new Error("Account changed"); }
      return { Authorization: `Bearer ${token}` };
    });
    return { client, key, build };
  }

  /** Preserve the existing replica names while isolating each user's tenant and database scope. */
  private key(scope: Scope): string {
    return `${scope.userId}:${scope.tenantId}:${this.options.dbName}`;
  }

  /** Read one scope's current health without opening data or restarting a blocked sync owner. */
  syncHealth(scope: Scope): SyncHealth | undefined {
    return this.client.syncHealth(this.key(scope));
  }

  /** Observe one scope immediately and return a disposer for route-owned notices. */
  observeSync(scope: Scope, listener: (health: SyncHealth | undefined) => void): () => void {
    return this.client.observeSync(this.key(scope), listener);
  }

  /** Resume only the denial a lookup observed, so old membership cannot undo a newer block. */
  resumeSync(scope: Scope, observed: SyncHealth | undefined): void {
    this.client.resumeSync(this.key(scope), observed);
  }

  /** Schedule explicit uploads with background sync so transfers cannot start concurrent runs. */
  async requestSync(tenantId: string): Promise<SyncOutcome> {
    return (await this.get(tenantId)).flush();
  }

  /** Reject stale async work before it can publish or confirm changes for a superseded account. */
  private assertCurrent(generation: number): void {
    if (generation !== this.generation) { throw new Error("Account changed"); }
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
    const { snapshotId } = attempt;
    const { client, key: destinationKey, build } = await this.selection(tenantId);
    // A different import destination is temporary and never replaces the workspace on screen.
    return client.withDatabase(destinationKey, build, async (destination) => {
      const through = await this.copySnapshot(destination, source.clientId, attempt, generation);
      // Confirm this attempt only; account changes and newer attempts must not inherit it.
      const confirm = () => source.write(
        // Recheck freshness before committing the source-local confirmation marker.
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
      const outcome = await destination.flush(through);
      this.assertCurrent(generation);
      if (outcome.kind === "pending") {
        return "Added on this device; waiting for upload confirmation. Local work is retained.";
      }
      if (outcome.kind !== "success") {
        throw new Error(outcome.kind === "stopped" ? "Account changed" : outcome.message);
      }
      await confirm();
      this.assertCurrent(generation);
      return "Local work uploaded. The original local copy is retained.";
    });
  }

  /** Commit objects and their receipt together so a retry cannot overwrite later tenant edits. */
  private copySnapshot(destination: D, sourceId: string, attempt: {
    snapshot: Record<string, RawRow[]>; snapshotId: string;
  }, generation: number): Promise<MutationReceipt | null> {
    const { snapshot, snapshotId } = attempt;
    const key = `transfer:${sourceId}:${snapshotId}`;
    // Deduplicate the immutable source snapshot, not current guest data.
    return destination.write(async (tx) => {
      this.assertCurrent(generation);
      const existing = await tx.local.get<{ through: MutationReceipt | null }>(key);
      if (existing) { return existing.through; }
      let lastWrite: MutationReceipt | null = null;
      const copied = this.options.copySnapshot?.(snapshot, sourceId) ?? snapshot;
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
