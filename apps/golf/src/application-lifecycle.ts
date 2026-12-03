import type { SyncSessionEvent, SyncSessionHandle } from "@maxhill/syncdb";
import { authClient } from "./features/auth/auth-client";
import { openDatabaseForUser, type DBInterface } from "./db";

/** Safety-net pull when SSE is quiet. */
const SYNC_INTERVAL_MS = 120_000;
/** Trailing debounce after local writes before pushing. */
const LOCAL_SYNC_DEBOUNCE_MS = 1_000;

type AuthStatus = "unknown" | "guest" | "authenticated";
type DbStatus = "idle" | "opening" | "ready" | "closing" | "failed";
type SyncStatus = "idle" | "in-flight" | "ok" | "failed" | "skipped";

type Deferred<T> = {
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
  promise: Promise<T>;
};

type LifecycleEvent =
  | { type: "app-start" }
  | { type: "auth-bootstrap" }
  | { type: "auth-callback-complete" }
  | { type: "sign-in-requested" }
  | { type: "sign-out-requested" }
  | { type: "ensure-db"; deferred: Deferred<DBInterface> }
  | { type: "auth-changed"; authenticated: boolean }
  | { type: "request-sync"; reason: string; deferred?: Deferred<void> };

type SyncSnapshot = {
  status: SyncStatus;
  inFlight: boolean;
  pending: boolean;
  running: boolean;
  reason: string | null;
  error: string | null;
};

export type LifecycleSnapshot = {
  auth: {
    status: AuthStatus;
    userID: string | null;
    epoch: number;
  };
  db: {
    status: DbStatus;
    error: string | null;
  };
  hasDb: boolean;
  sync: SyncSnapshot;
};

export type AuthLifecycleSnapshot = {
  status: AuthStatus;
  userID: string | null;
  authenticated: boolean;
};

type LifecycleListener = (snapshot: LifecycleSnapshot) => void;

declare global {
  interface Window {
    __appDB?: DBInterface;
    __appDBPromise?: Promise<DBInterface>;
    __appDBSyncSession?: SyncSessionHandle;
  }
}

class ApplicationLifecycleActor {
  private queue: LifecycleEvent[] = [];
  private processing = false;
  private bootstrapped = false;

  private db: DBInterface | undefined;
  private dbStatus: DbStatus = "idle";
  private dbError: string | null = null;

  private syncSession: SyncSessionHandle | undefined;
  private authEpoch = 0;
  private authHookRegistered = false;
  private authHookUnsubscribe: (() => void) | undefined;

  private authStatus: AuthStatus = "unknown";
  private currentUserID: string | null = null;

  private syncInFlight = false;
  private syncPending = false;
  private syncRunning = false;
  private syncStatus: SyncStatus = "idle";
  private syncReason: string | null = null;
  private syncError: string | null = null;
  private teardownPromise: Promise<void> = Promise.resolve();

  private listeners: Set<LifecycleListener> = new Set();

  bootstrap(): void {
    if (this.bootstrapped) {
      return;
    }

    this.bootstrapped = true;
    this.ensureAuthHookRegistered();
    this.enqueue({ type: "app-start" });
  }

  subscribe(listener: LifecycleListener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot());
    return () => this.listeners.delete(listener);
  }

  onAuthCallbackComplete(): void {
    this.enqueue({ type: "auth-callback-complete" });
  }

  requestSignIn(): void {
    this.enqueue({ type: "sign-in-requested" });
  }

  requestSignOut(): void {
    this.enqueue({ type: "sign-out-requested" });
  }

  ensureAuthHookRegistered(): void {
    if (this.authHookRegistered) {
      return;
    }

    this.authHookRegistered = true;
    this.authHookUnsubscribe = authClient.onAuthChange((authenticated) => {
      this.enqueue({ type: "auth-changed", authenticated });
    });
  }

  ensureDB(): Promise<DBInterface> {
    this.ensureAuthHookRegistered();

    if (this.db) {
      return Promise.resolve(this.db);
    }

    const deferred = createDeferred<DBInterface>();
    window.__appDBPromise = deferred.promise;
    this.enqueue({ type: "ensure-db", deferred });
    return deferred.promise;
  }

  requestSync(reason: string): Promise<void> {
    const deferred = createDeferred<void>();
    this.enqueue({ type: "request-sync", reason, deferred });
    return deferred.promise;
  }

  snapshot(): LifecycleSnapshot {
    return {
      auth: {
        status: this.authStatus,
        userID: this.currentUserID,
        epoch: this.authEpoch,
      },
      db: {
        status: this.dbStatus,
        error: this.dbError,
      },
      hasDb: Boolean(this.db),
      sync: {
        status: this.syncStatus,
        inFlight: this.syncInFlight,
        pending: this.syncPending,
        running: this.syncRunning,
        reason: this.syncReason,
        error: this.syncError,
      },
    };
  }

  authSnapshot(): AuthLifecycleSnapshot {
    return {
      status: this.authStatus,
      userID: this.currentUserID,
      authenticated: this.authStatus === "authenticated",
    };
  }

  async resetForTests(): Promise<void> {
    this.queue = [];
    await this.resetResources();
    await this.teardownPromise;
    this.syncInFlight = false;
    this.syncPending = false;
    this.syncStatus = "idle";
    this.syncReason = null;
    this.syncError = null;
    this.syncRunning = false;
    this.dbStatus = "idle";
    this.dbError = null;
    this.authStatus = "unknown";
    this.currentUserID = null;
    this.authHookUnsubscribe?.();
    this.authHookUnsubscribe = undefined;
    this.authHookRegistered = false;
    this.authEpoch += 1;
    this.bootstrapped = false;
    this.emitSnapshot();
  }

  private enqueue(event: LifecycleEvent): void {
    this.queue.push(event);
    if (!this.processing) {
      void this.drain();
    }
  }

  private async drain(): Promise<void> {
    this.processing = true;
    try {
      while (this.queue.length > 0) {
        const event = this.queue.shift();
        if (!event) {
          continue;
        }

        switch (event.type) {
          case "app-start":
            this.enqueue({ type: "auth-bootstrap" });
            break;
          case "auth-bootstrap":
            await this.refreshAuthFromAdapter("bootstrap");
            break;
          case "auth-callback-complete":
            await this.refreshAuthFromAdapter("callback");
            break;
          case "sign-in-requested":
            await authClient.authorize();
            break;
          case "sign-out-requested":
            await authClient.logout();
            break;
          case "ensure-db":
            await this.handleEnsureDb(event.deferred);
            break;
          case "auth-changed":
            await this.handleAuthChanged(event.authenticated);
            break;
          case "request-sync":
            this.handleSyncRequested(event.reason, event.deferred);
            break;
        }
      }
    } finally {
      this.processing = false;
    }
  }

  private emitSnapshot(): void {
    const snapshot = this.snapshot();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  private setDbStatus(status: DbStatus, error: string | null = null): void {
    this.dbStatus = status;
    this.dbError = error;
    this.emitSnapshot();
  }

  private async handleEnsureDb(deferred: Deferred<DBInterface>): Promise<void> {
    try {
      deferred.resolve(await this.ensureDbInstance());
    } catch (error) {
      this.setDbStatus(
        "failed",
        error instanceof Error ? error.message : String(error),
      );
      delete window.__appDBPromise;
      deferred.reject(error);
    }
  }

  private async ensureDbInstance(): Promise<DBInterface> {
    if (this.db) {
      return this.db;
    }

    await this.teardownPromise;

    this.setDbStatus("opening");
    try {
      const db = await this.openUntilStableAuthEpoch();
      this.db = db;
      window.__appDB = db;
      this.startSyncStrategies(db);
      this.setDbStatus("ready");
      return db;
    } catch (error) {
      this.db = undefined;
      delete window.__appDB;
      throw error;
    }
  }

  private async openUntilStableAuthEpoch(): Promise<DBInterface> {
    while (true) {
      const openingEpoch = this.authEpoch;
      const opened = await openDatabaseForUser(this.currentUserID);

      if (openingEpoch === this.authEpoch) {
        return opened;
      }

      await opened.close().catch((error) => {
        console.warn("Failed to close stale DB instance after auth transition", error);
      });
    }
  }

  private async handleAuthChanged(authenticated: boolean): Promise<void> {
    if (!authenticated) {
      this.authStatus = "guest";
      this.currentUserID = null;
      this.authEpoch += 1;
      this.emitSnapshot();
      await this.resetResources();
      return;
    }

    await this.refreshAuthFromAdapter("auth-change");
  }

  private async refreshAuthFromAdapter(
    source: "bootstrap" | "callback" | "auth-change",
  ): Promise<void> {
    const subjects = await authClient.getUserSubjects();
    const nextUserID = subjects?.userID ?? null;
    const nextStatus: AuthStatus = nextUserID ? "authenticated" : "guest";

    const identityChanged =
      this.authStatus !== nextStatus || this.currentUserID !== nextUserID;

    this.authStatus = nextStatus;
    this.currentUserID = nextUserID;
    this.emitSnapshot();

    if (identityChanged) {
      this.authEpoch += 1;
      await this.resetResources();
    }

    if (nextStatus !== "authenticated") {
      return;
    }

    if (identityChanged || source !== "bootstrap") {
      try {
        await this.ensureDbInstance();
      } catch (error) {
        console.warn("Failed to open DB after auth update", error);
      }
    }
  }

  private startSyncStrategies(db: DBInterface): void {
    void this.stopSyncStrategies();
    this.syncSession = db.startSyncSession({
      schedule: { intervalMs: SYNC_INTERVAL_MS },
      localChanges: { debounceMs: LOCAL_SYNC_DEBOUNCE_MS },
      upstreamChanges: true,
      onEvent: (event) => this.handleSyncEvent(event),
    });
    this.syncRunning = true;
    this.emitSnapshot();
    window.__appDBSyncSession = this.syncSession;
  }

  private async stopSyncStrategies(): Promise<void> {
    const session = this.syncSession;
    this.syncSession = undefined;
    this.syncRunning = false;
    this.syncInFlight = false;
    this.syncPending = false;
    this.syncStatus = "idle";
    this.syncReason = null;
    this.syncError = null;
    delete window.__appDBSyncSession;
    this.emitSnapshot();
    await session?.stop();
  }

  private handleSyncRequested(reason: string, deferred?: Deferred<void>): void {
    const session = this.syncSession;
    if (!session) {
      this.syncStatus = "skipped";
      this.syncReason = reason;
      this.syncError = "no-sync-session";
      this.emitSnapshot();
      deferred?.resolve();
      return;
    }

    session
      .requestSync(reason)
      .then(() => deferred?.resolve())
      .catch((error) => deferred?.reject(error));
  }

  private handleSyncEvent(event: SyncSessionEvent): void {
    if (!this.syncRunning || event.type !== "sync") {
      return;
    }

    this.syncInFlight = event.status === "in-flight";
    this.syncPending = event.pending;
    this.syncReason = event.reason;

    if (event.status === "ok") {
      this.syncStatus = "ok";
      this.syncError = null;
    } else if (event.status === "failed") {
      this.syncStatus = "failed";
      this.syncError = event.error ?? "unknown";
    } else if (event.status === "skipped") {
      this.syncStatus = "skipped";
      this.syncError = event.error ?? "missing-credentials";
    } else {
      this.syncStatus = "in-flight";
      this.syncError = null;
    }

    this.emitSnapshot();
  }

  private async resetResources(): Promise<void> {
    const stopSync = this.stopSyncStrategies();
    const dbToClose = this.db;

    this.db = undefined;
    delete window.__appDB;
    delete window.__appDBPromise;

    if (!dbToClose) {
      this.setDbStatus("idle");
      return;
    }

    this.setDbStatus("closing");

    this.teardownPromise = this.teardownPromise
      .catch(() => undefined)
      .then(async () => {
        await stopSync.catch((error) => {
          console.warn("Failed stopping sync session during auth invalidation", error);
        });
        await dbToClose.close().catch((error) => {
          console.warn("Failed to close DB instance during auth invalidation", error);
        });
      })
      .finally(() => {
        if (!this.db) {
          this.setDbStatus("idle");
        }
      });

    await Promise.resolve();
  }
}

const lifecycleActor = new ApplicationLifecycleActor();

export function bootstrapApplicationLifecycle(): void {
  lifecycleActor.bootstrap();
}

export function notifyAuthCallbackHandled(): void {
  lifecycleActor.onAuthCallbackComplete();
}

export function startAuthLogin(): void {
  lifecycleActor.requestSignIn();
}

export function startAuthLogout(): void {
  lifecycleActor.requestSignOut();
}

export async function get_DB(): Promise<DBInterface> {
  return lifecycleActor.ensureDB();
}

export function requestLifecycleSync(reason: string): Promise<void> {
  return lifecycleActor.requestSync(reason);
}

export function getLifecycleAuthSnapshot(): AuthLifecycleSnapshot {
  return lifecycleActor.authSnapshot();
}

export function onLifecycleSnapshot(listener: LifecycleListener): () => void {
  return lifecycleActor.subscribe(listener);
}

export function onLifecycleAuthSnapshot(
  listener: (auth: AuthLifecycleSnapshot) => void,
): () => void {
  return lifecycleActor.subscribe((snapshot) => {
    listener({
      status: snapshot.auth.status,
      userID: snapshot.auth.userID,
      authenticated: snapshot.auth.status === "authenticated",
    });
  });
}

export function __getLifecycleSnapshotForTests(): LifecycleSnapshot {
  return lifecycleActor.snapshot();
}

export function __resetApplicationLifecycleForTests(): Promise<void> {
  return lifecycleActor.resetForTests();
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { resolve, reject, promise };
}
