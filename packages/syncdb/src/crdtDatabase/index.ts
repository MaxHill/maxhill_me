import {
  CLIENT_STATE_STORE,
  Lifecycle,
  OPERATIONS_STORE,
  ROWS_STORE,
} from "../indexeddb/lifecycle.ts";
import { ClientState } from "../indexeddb/clientState.ts";
import { OperationLog } from "../indexeddb/operationLog.ts";
import { RowStore } from "../indexeddb/rowStore.ts";
import { PersistedLogicalClock } from "../persistedLogicalClock.ts";
import { Sync, SyncResponse } from "../sync/index.ts";
import { SyncResponseIntegrityError } from "../sync/errors.ts";
import { Table, TableModel, decodeStoredRow } from "../table.ts";
import { assert, promisifyIDBRequest } from "@maxhill/stdx";
import { type ORMapRow } from "../crdt.ts";
import { abortFailedTransaction, transactionDone } from "../utils.ts";
import { WriteScope, type WriteContext } from "../writeTransaction.ts";
import { assertValidDbName } from "../dbName.ts";
import { DatabaseSchema, EmptySchema, ModelSchema, RelationsOf, RowOf } from "../types.ts";
import {
  type SourceFilter,
  type SubscriptionCallbackHandler,
  TableSubscriptions,
} from "../tableSubscriptions.ts";

export class CRDTDatabase<
  TSchema extends DatabaseSchema = EmptySchema,
  TModels extends ModelSchema = {},
> {
  clientId: string;
  private lifecycle: Lifecycle;
  private clientState: ClientState;
  private rowStore: RowStore;
  private operationLog: OperationLog;
  private logicalClock: PersistedLogicalClock;
  private syncManager: Sync;
  private syncRemote: string;
  private dbName: string;
  private tableSubscriptions: TableSubscriptions;

  private tables: Map<string, Map<string, string[]>>;
  private readonly syncAbort = new AbortController();

  // Preserve the existing positional public API for callers.
  // eslint-disable-next-line max-params
  constructor(
    dbName: string,
    tables: Map<string, Map<string, string[]>>,
    syncRemote: string,
    sync: Sync,
    storageRepository: Lifecycle,
    clientId: string,
    private localDatabaseName: string = dbName,
    private models: Map<string, TableModel> = new Map(),
    private readonly tenantId?: string,
  ) {
    assertValidDbName(dbName);
    this.tables = tables;
    this.dbName = dbName;
    this.syncRemote = syncRemote;
    this.tableSubscriptions = new TableSubscriptions(localDatabaseName);

    this.lifecycle = storageRepository;
    this.clientState = new ClientState();
    this.rowStore = new RowStore();
    this.operationLog = new OperationLog();
    this.syncManager = sync;
    this.logicalClock = new PersistedLogicalClock(this.clientState);
    this.clientId = clientId;
  }

  async open(): Promise<CRDTDatabase<TSchema, TModels>> {
    await this.lifecycle.open(this.localDatabaseName);
    await this.loadClientState();
    this.tableSubscriptions.open();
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
  ): Table<TSchema[TTableName], RowOf<TModels, TTableName>, RelationsOf<TModels, TTableName>> {
    return this.scopedTable(tableName);
  }

  private scopedTable<K extends keyof TSchema & string>(name: K, writeScope?: WriteScope) {
    const tableName = name;
    const indexes = this.tables.get(tableName);
    if (!indexes) {
      const available = Array.from(this.tables.keys()).join(", ");
      throw new Error(
        `Database is not setup to have the table ${tableName}.` +
          `Available tables: ${available}`,
      );
    }
    return new Table<TSchema[K], RowOf<TModels, K>, RelationsOf<TModels, K>>(
      tableName,
      indexes,
      {
        model: this.models.get(tableName) ?? { relations: new Map() },
        tableFor: (relatedName) => this.table(relatedName as K),
        lifecycle: this.lifecycle,
        rowStore: this.rowStore,
        operationLog: this.operationLog,
        clientId: this.clientId,
        logicalClock: this.logicalClock,
        clientState: this.clientState,
        tableSubscriptions: this.tableSubscriptions,
        writeScope,
      },
    );
  }

  /** One committed multi-table view, with model decoding but no joined relations. */
  async snapshot<K extends keyof TSchema & string>(
    names: readonly K[],
  ): Promise<{ [P in K]: RowOf<TModels, P>[] }> {
    const tables = [...new Set(names)];
    for (const name of tables) {
      assert(this.tables.has(name), `Unknown table ${name}`);
    }
    const tx = this.lifecycle.transaction([ROWS_STORE], "readonly");
    const done = transactionDone(tx);
    try {
      const index = tx.objectStore(ROWS_STORE).index("by-table");
      const rows = await Promise.all(
        tables.map((name) => promisifyIDBRequest<ORMapRow[]>(index.getAll(name))),
      );
      await done;
      return Object.fromEntries(
        tables.map((name, i) => [
          name,
          rows[i]
            .map((row) => decodeStoredRow(row, this.models.get(name)))
            .filter((row) => row !== undefined),
        ]),
      ) as { [P in K]: RowOf<TModels, P>[] };
    } catch (error) {
      abortFailedTransaction(tx);
      await done.catch(() => {});
      throw error;
    }
  }

  /** Await only transaction-bound operations in the callback, never network/timers. */
  async write<T>(
    callback: (tx: WriteContext<TSchema, TModels>) => T | Promise<T>,
  ): Promise<T> {
    const tx = this.lifecycle.transaction(
      [ROWS_STORE, OPERATIONS_STORE, CLIENT_STATE_STORE],
      "readwrite",
    );
    const done = transactionDone(tx);
    const scope = new WriteScope(tx);
    let result: T;
    try {
      result = await callback({
        table: (name) => this.scopedTable(name, scope),
        local: scope.local,
      });
      scope.seal();
      await scope.drain();
      tx.commit();
      await done;
    } catch (error) {
      scope.seal();
      abortFailedTransaction(tx);
      await done.catch(() => {});
      throw error;
    }
    for (const name of scope.changed) {
      try {
        this.tableSubscriptions.notify(name, "local");
      } catch (error) {
        console.warn("Committed write; notification failed", error);
      }
    }
    return result;
  }

  async sync(response?: SyncResponse): Promise<{ clientId: string; lastMutationID: number }> {
    // To be able to more easily test this method we take an optional response
    if (!response) {
      assert(
        this.syncRemote && this.tenantId,
        "Local-only database cannot sync; configure an explicit tenantId",
      );
      const tx = this.lifecycle.transaction([CLIENT_STATE_STORE, OPERATIONS_STORE]);
      const syncRequest = await this.syncManager.createSyncRequest(tx, this.dbName);

      response = await this.syncManager.sendSyncRequest(this.syncRemote, syncRequest, {
        tenantId: this.tenantId,
        signal: this.syncAbort.signal,
      });
    }

    const responseIsValid = await this.syncManager.validateResponseHash(response);
    if (!responseIsValid) {
      throw new SyncResponseIntegrityError();
    }
    this.syncAbort.signal.throwIfAborted();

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
    const state = await this.clientState.getClientState(
      this.lifecycle.transaction(CLIENT_STATE_STORE),
    );
    return { clientId: state.clientId, lastMutationID: state.lastMutationID };
  }

  async close(): Promise<void> {
    this.syncAbort.abort();
    this.tableSubscriptions.close();
    this.lifecycle.close();
  }
}
