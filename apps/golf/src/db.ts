import { CRDTDatabase, newDatabase } from "@maxhill/syncdb";
import { promisifyIDBRequest } from "@maxhill/stdx";
import { authClient } from "./features/auth/auth-client";
import { UserSettingsService } from "./features/user-settings/user-settings-service";
import { reconcileDatabaseOwnership } from "./db-ownership";
import {
  onLocalWrite,
  onSchedule,
  onUpstreamChange,
  type StopHandle,
} from "./sync-strategies";

const SYNC_URL = import.meta.env.VITE_SYNC_URL || "http://localhost:3001/v3/sync";
/** Safety-net pull when SSE is quiet. */
const SYNC_INTERVAL_MS = 120_000;
/** Trailing debounce after local writes before pushing. */
const LOCAL_SYNC_DEBOUNCE_MS = 1_000;
const DB_NAME = "golf";
const LOCAL_DB_NAME = "golf-v3";

type AuthStatus = "unknown" | "guest" | "authenticated";
type DbStatus = "idle" | "opening" | "ready" | "closing" | "failed";
type SyncStatus = "idle" | "in-flight" | "ok" | "failed" | "skipped";

export type DBInterface = CRDTDatabase<{
  shot_types: {};
  clubs: {};
  shot_log: {};
  lag_putting_games: { byCreatedAt: string[] };
  user_settings: {};
  golf_rounds: { byStartedAt: string[] };
  golf_round_holes: {
    byRoundId: string[];
    byRoundAndHole: string[];
  };
}>;

declare global {
  interface Window {
    __appDB?: DBInterface;
    __appDBPromise?: Promise<DBInterface>;
    __appDBSyncStops?: StopHandle[];
    __appDBSyncReset?: () => void;
  }
}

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

class DatabaseLifecycleActor {
  private queue: LifecycleEvent[] = [];
  private processing = false;
  private bootstrapped = false;

  private db: DBInterface | undefined;
  private dbStatus: DbStatus = "idle";
  private dbError: string | null = null;

  private syncStops: StopHandle[] | undefined;
  private authEpoch = 0;
  private authHookRegistered = false;
  private authHookUnsubscribe: (() => void) | undefined;

  private authStatus: AuthStatus = "unknown";
  private currentUserID: string | null = null;

  private syncInFlight = false;
  private syncPending = false;
  private pendingSyncReason: string | null = null;
  private syncRunning = false;
  private syncStatus: SyncStatus = "idle";
  private syncReason: string | null = null;
  private syncError: string | null = null;
  private syncWaiters: Deferred<void>[] = [];
  private activeSyncRunToken = 0;
  private activeSyncRunPromise: Promise<void> | null = null;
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
    this.resolveSyncWaiters();
    await this.resetResources();
    await this.teardownPromise;
    this.syncInFlight = false;
    this.syncPending = false;
    this.pendingSyncReason = null;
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
      const opened = await buildAndOpenDatabase().then((db) =>
        withOwnershipEnforcement(db),
      );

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
    this.stopSyncStrategies();

    const requestSync = (reason: string): Promise<void> => this.requestSync(reason);

    this.syncStops = [
      onSchedule({ requestSync, intervalMs: SYNC_INTERVAL_MS }),
      onLocalWrite({ db, requestSync, debounceMs: LOCAL_SYNC_DEBOUNCE_MS }),
      onUpstreamChange({
        db,
        requestSync,
        syncUrl: SYNC_URL,
        dbName: DB_NAME,
        getToken: () => authClient.getToken(),
        onUnauthorized: async () => {
          const token = await authClient.getToken({ forceRefresh: true });
          if (token) {
            return true;
          }
          await authClient.logout();
          return false;
        },
      }),
    ];

    this.syncRunning = true;
    this.emitSnapshot();
    window.__appDBSyncStops = this.syncStops;
    window.__appDBSyncReset = () => this.resetSyncCycle();
  }

  private stopSyncStrategies(): Promise<void> | null {
    if (this.syncStops) {
      for (const handle of this.syncStops) {
        handle.stop();
      }
      this.syncStops = undefined;
      delete window.__appDBSyncStops;
    }

    this.syncRunning = false;
    const inFlight = this.resetSyncCycle();
    delete window.__appDBSyncReset;
    return inFlight;
  }

  private resetSyncCycle(): Promise<void> | null {
    const inFlight = this.activeSyncRunPromise;
    this.activeSyncRunToken += 1;
    this.activeSyncRunPromise = null;
    this.syncInFlight = false;
    this.syncPending = false;
    this.pendingSyncReason = null;
    this.syncStatus = "idle";
    this.syncReason = null;
    this.syncError = null;
    this.resolveSyncWaiters();
    this.emitSnapshot();
    return inFlight;
  }

  private handleSyncRequested(reason: string, deferred?: Deferred<void>): void {
    if (deferred) {
      this.syncWaiters.push(deferred);
    }

    if (!this.db) {
      this.syncStatus = "skipped";
      this.syncReason = reason;
      this.syncError = "no-db";
      this.resolveSyncWaiters();
      this.emitSnapshot();
      return;
    }

    if (this.syncInFlight) {
      this.syncPending = true;
      this.pendingSyncReason = reason;
      this.emitSnapshot();
      return;
    }

    this.syncInFlight = true;
    this.syncStatus = "in-flight";
    this.syncReason = reason;
    this.syncError = null;
    this.emitSnapshot();

    const runToken = this.activeSyncRunToken + 1;
    this.activeSyncRunToken = runToken;
    const runPromise = this.runSyncLoop(reason, runToken);
    this.activeSyncRunPromise = runPromise;
    void runPromise;
  }

  private async runSyncLoop(initialReason: string, runToken: number): Promise<void> {
    let reason: string | null = initialReason;

    try {
      while (reason) {
        if (this.activeSyncRunToken !== runToken) {
          break;
        }

        const db = this.db;
        if (!db) {
          this.syncStatus = "skipped";
          this.syncReason = reason;
          this.syncError = "no-db";
          break;
        }

        const token = await authClient.getToken();
        if (this.activeSyncRunToken !== runToken) {
          break;
        }

        if (!token) {
          this.syncStatus = "skipped";
          this.syncReason = reason;
          this.syncError = "no-token";
        } else {
          try {
            await db.sync();
            if (this.activeSyncRunToken !== runToken) {
              break;
            }
            this.syncStatus = "ok";
            this.syncReason = reason;
            this.syncError = null;
          } catch (error) {
            if (this.activeSyncRunToken !== runToken) {
              break;
            }
            this.syncStatus = "failed";
            this.syncReason = reason;
            this.syncError = error instanceof Error ? error.message : String(error);
            console.warn(`Sync failed (${reason})`, error);
          }
        }

        this.emitSnapshot();

        if (!this.syncPending) {
          reason = null;
          continue;
        }

        reason = this.pendingSyncReason ?? `${reason}-retry`;
        this.syncPending = false;
        this.pendingSyncReason = null;
      }
    } finally {
      if (this.activeSyncRunToken === runToken) {
        this.syncInFlight = false;
        this.activeSyncRunPromise = null;
        this.resolveSyncWaiters();
        this.emitSnapshot();
      }
    }
  }

  private resolveSyncWaiters(): void {
    const waiters = this.syncWaiters;
    this.syncWaiters = [];
    for (const waiter of waiters) {
      waiter.resolve();
    }
  }

  private async resetResources(): Promise<void> {
    const inFlightSync = this.stopSyncStrategies();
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
        await inFlightSync?.catch((error) => {
          console.warn("Failed waiting for in-flight sync during auth invalidation", error);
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

const lifecycleActor = new DatabaseLifecycleActor();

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

export function __getDbLifecycleSnapshotForTests(): LifecycleSnapshot {
  return lifecycleActor.snapshot();
}

export function __resetDbLifecycleForTests(): Promise<void> {
  return lifecycleActor.resetForTests();
}

async function withOwnershipEnforcement(db: DBInterface): Promise<DBInterface> {
  const subjects = await authClient.getUserSubjects();
  const currentUserID = subjects?.userID ?? null;
  const settings = new UserSettingsService(db);
  const storedOwnerUserID = await settings.getDatabaseOwnerUserID();

  const result = await reconcileDatabaseOwnership({
    context: db,
    currentUserID,
    storedOwnerUserID,
    claimOwnerUserID: async (candidateDb, userID) => {
      const ownerSettings = new UserSettingsService(candidateDb);
      await ownerSettings.setDatabaseOwnerUserID(userID);
    },
    resetForNewOwner: async (candidateDb, userID) => {
      await candidateDb.close();
      await deleteLocalDatabase(LOCAL_DB_NAME);
      const replacementDb = await buildAndOpenDatabase();
      const replacementSettings = new UserSettingsService(replacementDb);
      await replacementSettings.setDatabaseOwnerUserID(userID);
      return replacementDb;
    },
  });

  return result.context;
}

function buildAndOpenDatabase(): Promise<DBInterface> {
  return newDatabase(DB_NAME)
    .withLocalDatabaseName(LOCAL_DB_NAME)
    .addTable("shot_types", {})
    .addTable("clubs", {})
    .addTable("shot_log", {})
    .addTable("lag_putting_games", { byCreatedAt: ["createdAt"] })
    .addTable("user_settings", {})
    .addTable("golf_rounds", { byStartedAt: ["startedAt"] })
    .addTable("golf_round_holes", {
      byRoundId: ["roundId"],
      byRoundAndHole: ["roundId", "holeNumber"],
    })
    .withSyncRemote(SYNC_URL)
    .withSyncHeaders(async () => {
      const token = await authClient.getToken();
      if (!token) {
        return {};
      }
      return { Authorization: `Bearer ${token}` };
    })
    .withOnUnauthorized(async () => {
      const token = await authClient.getToken();
      if (token) {
        return true;
      }
      authClient.logout();
      return false;
    })
    .build()
    .open();
}

async function deleteLocalDatabase(name: string): Promise<void> {
  const request = indexedDB.deleteDatabase(name);
  request.onblocked = () => {
    console.warn(`Close other Golf tabs to finish replacing local database '${name}'.`);
  };
  await promisifyIDBRequest(request);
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
