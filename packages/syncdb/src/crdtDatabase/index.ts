import {
  CLIENT_STATE_STORE,
  Lifecycle,
  OPERATIONS_STORE,
  ROWS_STORE,
} from "../indexeddb/lifecycle.ts";
import { ClientState } from "../indexeddb/clientState.ts";
import { OperationLog } from "../indexeddb/operationLog.ts";
import { RowStore } from "../indexeddb/rowStore.ts";
import { LWWField, ROW_KEY } from "../crdt.ts";
import { PersistedLogicalClock } from "../persistedLogicalClock.ts";
import { MissingSyncCredentialsError, Sync, SyncResponse } from "../sync/index.ts";
import { promisifyIDBRequest } from "../utils.ts";
import { Table } from "../table.ts";
import { DatabaseSchema, EmptySchema } from "../types.ts";
import {
  type SourceFilter,
  type SubscriptionCallbackHandler,
  TableSubscriptions,
} from "../tableSubscriptions.ts";
import { assertValidDbName } from "../dbName.ts";
import { syncPostUrlFromBaseUrl } from "../sync/endpoints.ts";
import { SyncSession, SyncSessionHandle, SyncSessionOptions } from "./syncSession.ts";

export class CRDTDatabase<TSchema extends DatabaseSchema = EmptySchema> {
  clientId: string;
  private lifecycle: Lifecycle;
  private clientState: ClientState;
  private rowStore: RowStore;
  private operationLog: OperationLog;
  private logicalClock: PersistedLogicalClock;
  private syncManager: Sync;
  private syncServerBaseUrl: string;
  private syncPostUrl: string;
  private dbName: string;
  private tableSubscriptions: TableSubscriptions;

  private tables: Map<string, Map<string, string[]>>;
  private syncSession: SyncSession | null = null;
  private closePromise: Promise<void> | null = null;
  private isOpen = false;

  // Preserve the existing positional public API for callers.
  // eslint-disable-next-line max-params
  constructor(
    dbName: string = "crdt-db",
    tables: Map<string, Map<string, string[]>>,
    syncServerBaseUrl: string,
    sync: Sync,
    storageRepository: Lifecycle,
    clientId: string,
    private localDatabaseName: string = dbName,
  ) {
    assertValidDbName(dbName);
    this.tables = tables;
    this.dbName = dbName;
    this.syncServerBaseUrl = syncServerBaseUrl;
    this.syncPostUrl = syncServerBaseUrl ? syncPostUrlFromBaseUrl(syncServerBaseUrl) : "";
    this.tableSubscriptions = new TableSubscriptions();

    this.lifecycle = storageRepository;
    this.clientState = new ClientState();
    this.rowStore = new RowStore(storageRepository.indexes);
    this.operationLog = new OperationLog();
    this.syncManager = sync;
    this.logicalClock = new PersistedLogicalClock(this.clientState);
    this.clientId = clientId;
  }

  async open(): Promise<CRDTDatabase<TSchema>> {
    await this.closePromise;
    if (this.isOpen) {
      return this;
    }
    await this.lifecycle.open(this.localDatabaseName);
    await this.loadClientState();
    this.isOpen = true;
    return this;
  }

  private async loadClientState(): Promise<void> {
    const tx = this.lifecycle.transaction([CLIENT_STATE_STORE], "readwrite");
    const state = await this.clientState.getClientState(tx);
    if (state.clientId) {
      this.clientId = state.clientId;
    } else {
      await this.clientState.saveClientId(tx, this.clientId);
    }
    await this.lifecycle.commit(tx);
  }

  /**
   * Subscribe to data changes across all tables.
   * Second argument filters origin: `"all"` (default), `"local"`, or `"remote"`.
   */
  subscribe(handler: SubscriptionCallbackHandler, source: SourceFilter = "all"): () => void {
    return this.tableSubscriptions.subscribeDatabase(handler, source);
  }

  table<TTableName extends keyof TSchema & string>(
    tableName: TTableName,
  ): Table<TSchema[TTableName]> {
    const indexes = this.tables.get(tableName);
    if (!indexes) {
      const available = Array.from(this.tables.keys()).join(", ");
      throw new Error(
        `Database is not setup to have the table ${tableName}.` + `Available tables: ${available}`,
      );
    }
    return new Table(tableName, indexes, {
      lifecycle: this.lifecycle,
      rowStore: this.rowStore,
      operationLog: this.operationLog,
      clientId: this.clientId,
      logicalClock: this.logicalClock,
      clientState: this.clientState,
      tableSubscriptions: this.tableSubscriptions,
    });
  }

  /**
   * Get all rows in a table (uses IndexedDB index)
   * TODO: This should be removed in favor of query
   */
  async getAllRows(table: string): Promise<Map<IDBValidKey, Record<string, any>>> {
    const tx = this.lifecycle.transaction([ROWS_STORE], "readonly");
    const store = tx.objectStore("rows");
    const index = store.index("by-table");
    const records = await promisifyIDBRequest(index.getAll(table));

    const result = new Map<IDBValidKey, Record<string, any>>();
    for (const row of records) {
      if (Object.keys(row.fields).length > 0) {
        let rowData: Record<string, any> = {};
        for (const [field, fieldState] of Object.entries(row.fields)) {
          rowData[field] = (fieldState as LWWField).value;
        }

        rowData = Object.assign({ _key: row[ROW_KEY] }, rowData);
        result.set(row[ROW_KEY], rowData);
      }
    }

    return result;
  }

  /** Resolves without a request when configured credentials are unavailable. */
  async sync(response?: SyncResponse): Promise<void> {
    await this.syncInternal(response);
  }

  private async syncInternal(response?: SyncResponse): Promise<"ok" | "skipped"> {
    // To be able to more easily test this method we take an optional response
    if (!response) {
      const tx = this.lifecycle.transaction([CLIENT_STATE_STORE, OPERATIONS_STORE]);
      const syncRequest = await this.syncManager.createSyncRequest(tx, this.dbName);

      try {
        response = await this.syncManager.sendSyncRequest(this.syncPostUrl, syncRequest);
      } catch (error) {
        if (error instanceof MissingSyncCredentialsError) {
          return "skipped";
        }
        throw error;
      }
    }

    const responseIsValid = await this.syncManager.validateResponseHash(response);
    if (!responseIsValid) {
      console.warn("Dropping invalid sync response without crashing the client.");
      return "ok";
    }

    const writeTx = this.lifecycle.transaction(
      [CLIENT_STATE_STORE, OPERATIONS_STORE, ROWS_STORE],
      "readwrite",
    );
    const changedTables = await this.syncManager.handleSyncResponse(
      writeTx,
      this.logicalClock,
      response,
    );
    await this.lifecycle.commit(writeTx);

    for (const table of changedTables) {
      this.tableSubscriptions.notify(table, "remote");
    }
    return "ok";
  }

  startSyncSession(options: SyncSessionOptions = {}): SyncSessionHandle {
    if (!this.isOpen) {
      throw new Error("Database must be open before starting sync session");
    }
    if (this.syncSession) {
      throw new Error("Sync session already running");
    }
    if (!this.syncServerBaseUrl) {
      throw new Error("Sync remote is not configured");
    }

    const session = new SyncSession(
      {
        sync: () => this.syncInternal(),
        subscribe: (handler, source) => this.subscribe(handler, source),
        clientId: this.clientId,
      },
      this.syncManager,
      this.syncServerBaseUrl,
      this.dbName,
      options,
    );
    this.syncSession = session;
    session.start();

    return {
      requestSync: (reason?: string) => session.requestSync(reason),
      stop: async () => {
        if (this.syncSession !== session) {
          return;
        }
        this.syncSession = null;
        await session.stop();
      },
    };
  }

  async close(): Promise<void> {
    if (this.closePromise) {
      return this.closePromise;
    }
    const closePromise = (async () => {
      const activeSession = this.syncSession;
      this.syncSession = null;
      if (activeSession) {
        await activeSession.stop();
      }
      if (!this.isOpen) {
        return;
      }
      this.isOpen = false;
      this.lifecycle.close();
    })().finally(() => {
      this.closePromise = null;
    });
    this.closePromise = closePromise;
    return closePromise;
  }
}
