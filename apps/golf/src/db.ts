import { CRDTDatabase, newDatabase } from "@maxhill/syncdb";
import { promisifyIDBRequest } from "@maxhill/stdx";
import { authClient } from "./features/auth/auth-client";
import { UserSettingsService } from "./features/user-settings/user-settings-service";
import { reconcileDatabaseOwnership } from "./db-ownership";
import {
  createRequestSync,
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
  | { type: "ensure-db"; deferred: Deferred<DBInterface> }
  | { type: "auth-changed"; authenticated: boolean };

class DatabaseLifecycleActor {
  private queue: LifecycleEvent[] = [];
  private processing = false;
  private db: DBInterface | undefined;
  private syncStops: StopHandle[] | undefined;
  private syncReset: (() => void) | undefined;
  private authEpoch = 0;
  private authHookRegistered = false;

  ensureAuthHookRegistered(): void {
    if (this.authHookRegistered) {
      return;
    }

    this.authHookRegistered = true;
    authClient.onAuthChange((authenticated) => {
      this.authEpoch += 1;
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

  async resetForTests(): Promise<void> {
    this.queue = [];
    await this.resetResources();
    this.authEpoch += 1;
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

        if (event.type === "ensure-db") {
          await this.handleEnsureDb(event.deferred);
          continue;
        }

        await this.handleAuthChanged(event.authenticated);
      }
    } finally {
      this.processing = false;
    }
  }

  private async handleEnsureDb(deferred: Deferred<DBInterface>): Promise<void> {
    try {
      if (this.db) {
        deferred.resolve(this.db);
        return;
      }

      const db = await this.openUntilStableAuthEpoch();
      this.db = db;
      window.__appDB = db;
      this.startSyncStrategies(db);
      deferred.resolve(db);
    } catch (error) {
      delete window.__appDBPromise;
      deferred.reject(error);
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
    await this.resetResources();

    if (!authenticated) {
      return;
    }

    const deferred = createDeferred<DBInterface>();
    try {
      await this.handleEnsureDb(deferred);
      await deferred.promise;
    } catch (error) {
      console.warn("Failed to reset DB singleton after auth change", error);
    }
  }

  private startSyncStrategies(db: DBInterface): void {
    this.stopSyncStrategies();

    const { requestSync, reset } = createRequestSync({
      db,
      getToken: () => authClient.getToken(),
    });
    this.syncReset = reset;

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

    window.__appDBSyncStops = this.syncStops;
    window.__appDBSyncReset = this.syncReset;
  }

  private stopSyncStrategies(): void {
    if (this.syncStops) {
      for (const handle of this.syncStops) {
        handle.stop();
      }
      this.syncStops = undefined;
      delete window.__appDBSyncStops;
    }

    if (this.syncReset) {
      this.syncReset();
      this.syncReset = undefined;
      delete window.__appDBSyncReset;
    }
  }

  private async resetResources(): Promise<void> {
    this.stopSyncStrategies();

    if (this.db) {
      await this.db.close().catch((error) => {
        console.warn("Failed to close DB instance during auth invalidation", error);
      });
    }

    this.db = undefined;
    delete window.__appDB;
    delete window.__appDBPromise;
  }
}

const lifecycleActor = new DatabaseLifecycleActor();

export async function get_DB(): Promise<DBInterface> {
  return lifecycleActor.ensureDB();
}

export async function __resetDbLifecycleForTests(): Promise<void> {
  await lifecycleActor.resetForTests();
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
