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
import { Sync, SyncResponse } from "../sync/index.ts";
import { SyncResponseIntegrityError } from "../sync/errors.ts";
import { promisifyIDBRequest } from "../utils.ts";
import { Table, TableModel } from "../table.ts";
import { DatabaseSchema, EmptySchema, ModelSchema, RelationsOf, RowOf } from "../types.ts";
import {
  type SourceFilter,
  type SubscriptionCallbackHandler,
  TableSubscriptions,
} from "../tableSubscriptions.ts";
import { assertValidDbName } from "../dbName.ts";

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

  // Preserve the existing positional public API for callers.
  // eslint-disable-next-line max-params
  constructor(
    dbName: string = "crdt-db",
    tables: Map<string, Map<string, string[]>>,
    syncRemote: string,
    sync: Sync,
    storageRepository: Lifecycle,
    clientId: string,
    private localDatabaseName: string = dbName,
    private models: Map<string, TableModel> = new Map(),
  ) {
    assertValidDbName(dbName);
    this.tables = tables;
    this.dbName = dbName;
    this.syncRemote = syncRemote;
    this.tableSubscriptions = new TableSubscriptions(localDatabaseName);

    this.lifecycle = storageRepository;
    this.clientState = new ClientState();
    this.rowStore = new RowStore(storageRepository.indexes);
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
    const indexes = this.tables.get(tableName);
    if (!indexes) {
      const available = Array.from(this.tables.keys()).join(", ");
      throw new Error(
        `Database is not setup to have the table ${tableName}.` + `Available tables: ${available}`,
      );
    }
    return new Table(tableName, indexes, {
      model: this.models.get(tableName) ?? { relations: new Map() },
      tableFor: (name) => this.table(name as TTableName),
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

  async sync(response?: SyncResponse): Promise<void> {
    // To be able to more easily test this method we take an optional response
    if (!response) {
      const tx = this.lifecycle.transaction([CLIENT_STATE_STORE, OPERATIONS_STORE]);
      const syncRequest = await this.syncManager.createSyncRequest(tx, this.dbName);

      response = await this.syncManager.sendSyncRequest(this.syncRemote, syncRequest);
    }

    const responseIsValid = await this.syncManager.validateResponseHash(response);
    if (!responseIsValid) {
      throw new SyncResponseIntegrityError();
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
  }

  async close(): Promise<void> {
    this.tableSubscriptions.close();
    this.lifecycle.close();
  }
}
