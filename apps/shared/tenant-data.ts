/** App policy shared by Golf and Streaks, deliberately outside SyncDB. */
import type { CRDTDatabase, MutationReceipt, RawRow } from "../../packages/syncdb/src/index.ts";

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
  private readonly databases = new Map<string, Promise<D>>();
  private readonly stops = new Map<string, () => void>();
  private guest?: Promise<D>;
  private generation = 0;
  private statusValue = "";
  onStatus?: (message: string) => void;
  get status(): string {
    return this.statusValue;
  }
  set status(message: string) {
    this.statusValue = message;
    this.onStatus?.(message);
  }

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
    options.auth.onAuthChange(() => {
      this.generation++;
      for (const stop of this.stops.values()) {
        stop();
      }
      this.stops.clear();
      for (const pending of this.databases.values()) {
        void pending.then((db) => db.close()).catch(() => {});
      }
      this.databases.clear();
      this.status = "";
    });
  }

  getLocal(): Promise<D> {
    return (this.guest ??= this.options.guest());
  }

  async hasLocalWork(): Promise<boolean> {
    if (!this.options.eligible.length) {
      return false;
    }
    const source = await this.getLocal();
    const snapshot = await source.snapshot(this.options.eligible);
    return Object.values(snapshot).some((objects) => objects.length > 0);
  }

  async get(tenantId = tenantInPath()): Promise<D> {
    if (!tenantId) {
      return this.getLocal();
    } // App URL selection, never an SDK default.
    const userId = await this.options.auth.getStoredUserID();
    if (!userId) {
      throw new Error("Sign in to open this tenant; local work remains separate");
    }
    const key = `${userId}:${tenantId}:${this.options.dbName}`;
    let pending = this.databases.get(key);
    if (!pending) {
      const generation = this.generation;
      pending = this.options
        .build(key, { userId, tenantId }, async () => {
          const token = await this.options.auth.getToken();
          if (!token || (await this.options.auth.getStoredUserID()) !== userId) {
            throw new Error("Account changed");
          }
          return { Authorization: `Bearer ${token}` };
        })
        .then(async (db) => {
          if (generation !== this.generation) {
            await db.close();
            throw new Error("Account changed");
          }
          this.stops.set(key, this.startSync(db, { userId, tenantId }));
          return db;
        })
        .catch((error) => {
          if (this.databases.get(key) === pending) {
            this.databases.delete(key);
          }
          throw error;
        });
      this.databases.set(key, pending);
    }
    return pending;
  }

  private startSync(db: D, scope: Scope): () => void {
    let stopped = false,
      running = false,
      again = false;
    const sync = async () => {
      if (stopped) {
        return;
      }
      if (running) {
        again = true;
        return;
      }
      running = true;
      do {
        again = false;
        try {
          await db.sync();
        } catch (error) {
          if (!stopped) {
            this.status = error instanceof Error ? error.message : String(error);
          }
          if (
            error instanceof Error &&
            ["TENANT_ACCESS_DENIED", "SYNC_ENDPOINT_RETIRED"].includes(error.name)
          ) {
            stop();
          }
        }
      } while (again && !stopped);
      running = false;
    };
    const unsubscribe = db.subscribe(() => void sync(), "local");
    const timer = window.setInterval(() => void sync(), 60_000);
    const online = () => void sync();
    window.addEventListener("online", online);
    const subscription = this.options.subscribe?.(db, scope, online, () => {
      this.status = "Tenant access denied; local data is retained";
      stop();
    });
    const stop = () => {
      stopped = true;
      unsubscribe();
      clearInterval(timer);
      window.removeEventListener("online", online);
      subscription?.();
    };
    void sync();
    return stop;
  }

  async addLocalWork(tenantId: string): Promise<string> {
    const userId = await this.options.auth.getStoredUserID();
    if (!userId) {
      throw new Error("Sign in before choosing a destination");
    }
    const source = await this.getLocal();
    // One source readonly transaction finishes before destination work starts.
    const captured = await source.snapshot(this.options.eligible);
    const bytes = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(JSON.stringify(captured)),
    );
    const capturedId = Array.from(new Uint8Array(bytes), (x) =>
      x.toString(16).padStart(2, "0"),
    ).join("");
    const attemptKey = `attempt:${userId}:${tenantId}:${this.options.dbName}`;
    type Attempt = { snapshot: typeof captured; snapshotId: string; confirmed: boolean };
    // A retry after later source edits still uses the original unconfirmed
    // snapshot. The source transaction ends before destination transactions.
    const attempt = await source.write(async (tx) => {
      const previous = await tx.local.get<Attempt>(attemptKey);
      if (previous && !previous.confirmed) {
        return previous;
      }
      const next = { snapshot: captured, snapshotId: capturedId, confirmed: false };
      await tx.local.set(attemptKey, next);
      return next;
    });
    if ((await this.options.auth.getStoredUserID()) !== userId) {
      throw new Error("Account changed");
    }
    const { snapshot, snapshotId } = attempt;
    const destination = await this.get(tenantId);
    const key = `transfer:${source.clientId}:${snapshotId}`;
    const through = await destination.write(async (tx) => {
      const existing = await tx.local.get<{ through: MutationReceipt | null }>(key);
      if (existing) {
        return existing.through;
      }
      let lastWrite: MutationReceipt | null = null;
      const copied = this.options.copySnapshot?.(snapshot, source.clientId) ?? snapshot;
      for (const [table, objects] of Object.entries(copied)) {
        for (const object of objects) {
          lastWrite = await tx.table(table).set(object._key, object);
        }
      }
      await tx.local.set(key, { through: lastWrite, snapshotId });
      return lastWrite;
    });
    if (!through) {
      await source.write((tx) => tx.local.set(attemptKey, { ...attempt, confirmed: true }));
      return "No local work to add. The local copy is unchanged.";
    }
    const acknowledgement = await destination.sync();
    if (
      acknowledgement.clientId !== through.clientId ||
      acknowledgement.lastMutationID < through.mutationID
    ) {
      return "Added on this device; waiting for upload confirmation. Local work is retained.";
    }
    await source.write((tx) => tx.local.set(attemptKey, { ...attempt, confirmed: true }));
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
