import { CRDTDatabase } from "./index.ts";
import { Lifecycle } from "../indexeddb/lifecycle.ts";
import { ClientState } from "../indexeddb/clientState.ts";
import { RowStore } from "../indexeddb/rowStore.ts";
import { OperationLog } from "../indexeddb/operationLog.ts";
import { IndexDefinition } from "../indexes.ts";
import { PersistedLogicalClock } from "../persistedLogicalClock.ts";
import { OnUnauthorizedHandler, Sync, SyncHeadersProvider } from "../sync/index.ts";
import { DatabaseSchema, EmptySchema, MergeSchema } from "../types.ts";
import { assertValidDbName } from "../dbName.ts";
import {
  normalizeSyncServerBaseUrl,
  normalizeSyncServerBaseUrlFromLegacySyncUrl,
} from "../sync/endpoints.ts";

export class CRDTDatabaseBuilder<TSchema extends DatabaseSchema = EmptySchema> {
  dbName: string;
  clientId: string;
  syncServerBaseUrl?: string;
  private localDatabaseName?: string;
  private tables: Map<string, Map<string, string[]>> = new Map();

  // Should these be part of the config?
  lifecycle?: Lifecycle;
  logicalClock?: PersistedLogicalClock;
  syncManager?: Sync;
  private headersProvider?: SyncHeadersProvider;
  private onUnauthorized?: OnUnauthorizedHandler;

  constructor(dbName: string, clientIdGenerator?: () => string) {
    assertValidDbName(dbName);
    this.dbName = dbName;
    this.clientId = clientIdGenerator ? clientIdGenerator() : crypto.randomUUID();
  }

  withLocalDatabaseName(name: string): CRDTDatabaseBuilder<TSchema> {
    assertValidDbName(name);
    this.localDatabaseName = name;
    return this;
  }

  withSyncServer(baseUrl: string): CRDTDatabaseBuilder<TSchema> {
    this.syncServerBaseUrl = normalizeSyncServerBaseUrl(baseUrl);
    return this;
  }

  /**
   * @deprecated Use .withSyncServer(baseUrl) instead.
   */
  withSyncRemote(remoteUrl: string): CRDTDatabaseBuilder<TSchema> {
    this.syncServerBaseUrl = normalizeSyncServerBaseUrlFromLegacySyncUrl(remoteUrl);
    return this;
  }

  addTable<TTableName extends string, TIndexes extends Record<string, string[]>>(
    table: TTableName,
    indexes: TIndexes,
  ): CRDTDatabaseBuilder<MergeSchema<TSchema, TTableName, TIndexes>> {
    if (this.tables.has(table)) {
      console.warn(`Overriding table ${table}, that already existed.`);
    }
    this.tables.set(table, new Map(Object.entries(indexes)));

    return this as unknown as CRDTDatabaseBuilder<MergeSchema<TSchema, TTableName, TIndexes>>;
  }

  withCustomStorageRepository(repository: Lifecycle): CRDTDatabaseBuilder<TSchema> {
    this.lifecycle = repository;
    return this;
  }

  withCustomSync(syncManager: Sync): CRDTDatabaseBuilder<TSchema> {
    this.syncManager = syncManager;
    return this;
  }

  withClientId(clientId: string): CRDTDatabaseBuilder<TSchema> {
    this.clientId = clientId;
    return this;
  }

  withSyncHeaders(handler: SyncHeadersProvider): CRDTDatabaseBuilder<TSchema> {
    this.headersProvider = handler;
    return this;
  }

  withOnUnauthorized(handler: OnUnauthorizedHandler): CRDTDatabaseBuilder<TSchema> {
    this.onUnauthorized = handler;
    return this;
  }

  build(): CRDTDatabase<TSchema> {
    // Convert Map to IndexDefinition[] for Lifecycle
    const indexDefinitions: IndexDefinition[] = [];
    for (const [tableName, indexes] of this.tables) {
      for (const [indexName, keys] of indexes) {
        indexDefinitions.push({ name: indexName, table: tableName, keys });
      }
    }

    const lifecycle = this.lifecycle || new Lifecycle(indexDefinitions);
    const clientState = new ClientState();
    const rowStore = new RowStore(lifecycle.indexes);
    const operationLog = new OperationLog();
    const syncManager =
      this.syncManager ||
      new Sync(clientState, rowStore, operationLog, this.headersProvider, this.onUnauthorized);
    const syncServerBaseUrl = this.syncServerBaseUrl || "";

    return new CRDTDatabase<TSchema>(
      this.dbName,
      this.tables,
      syncServerBaseUrl,
      syncManager,
      lifecycle,
      this.clientId,
      this.localDatabaseName,
    );
  }
}

export function newDatabase(dbName: string): CRDTDatabaseBuilder<EmptySchema> {
  return new CRDTDatabaseBuilder(dbName);
}
