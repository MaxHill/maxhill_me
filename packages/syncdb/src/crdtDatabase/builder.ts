import { CRDTDatabase } from "./index.ts";
import { Lifecycle } from "../indexeddb/lifecycle.ts";
import { ClientState } from "../indexeddb/clientState.ts";
import { RowStore } from "../indexeddb/rowStore.ts";
import { OperationLog } from "../indexeddb/operationLog.ts";
import { IndexDefinition } from "../indexes.ts";
import { OnUnauthorizedHandler, Sync, SyncHeadersProvider } from "../sync/index.ts";
import {
  AddRelation,
  AnyRow,
  DatabaseSchema,
  Decoder,
  EmptySchema,
  MergeSchema,
  ModelSchema,
} from "../types.ts";
import { assertValidDbName } from "../dbName.ts";
import { TableModel } from "../table.ts";
import { assert } from "@maxhill/stdx";

export class CRDTDatabaseBuilder<
  TSchema extends DatabaseSchema = EmptySchema,
  TModels extends ModelSchema = {},
> {
  dbName: string;
  clientId: string;
  syncRemote?: string;
  private localDatabaseName?: string;
  private tenantId?: string;
  private tables: Map<string, Map<string, string[]>> = new Map();
  private models: Map<string, TableModel> = new Map();

  lifecycle?: Lifecycle;
  syncManager?: Sync;
  private headersProvider?: SyncHeadersProvider;
  private onUnauthorized?: OnUnauthorizedHandler;
  private upstreamChanges = false;

  constructor(dbName: string) {
    assertValidDbName(dbName);
    this.dbName = dbName;
    this.clientId = crypto.randomUUID();
  }

  withLocalDatabaseName(name: string): CRDTDatabaseBuilder<TSchema, TModels> {
    assert(name.length > 0, "Local database name must not be empty");
    this.localDatabaseName = name;
    return this;
  }

  /** Bind an explicit remote scope; managed clients can also listen for upstream changes. */
  withSyncRemote(
    remoteUrl: string,
    scope: { tenantId: string; upstreamChanges?: boolean },
  ): CRDTDatabaseBuilder<TSchema, TModels> {
    assert(scope?.tenantId?.trim(), "Sync requires an explicit tenantId");
    this.tenantId = scope.tenantId;
    this.syncRemote = remoteUrl;
    this.upstreamChanges = scope.upstreamChanges ?? false;
    return this;
  }

  /**
   * Register a table. Pass `decode` to give its rows a type: every read runs
   * stored rows through it, and writes only accept fields of that type.
   */
  addTable<
    TTableName extends string,
    TIndexes extends Record<string, string[]>,
    TRow extends AnyRow = AnyRow,
  >(
    table: TTableName,
    indexes: TIndexes,
    options: { decode?: Decoder<TRow> } = {},
  ): CRDTDatabaseBuilder<
    MergeSchema<TSchema, TTableName, TIndexes>,
    Omit<TModels, TTableName> & { [K in TTableName]: { row: TRow; relations: {} } }
  > {
    if (this.tables.has(table)) {
      console.warn(`Overriding table ${table}, that already existed.`);
    }
    this.tables.set(table, new Map(Object.entries(indexes)));
    this.models.set(table, { decode: options.decode, relations: new Map() });

    return this as any;
  }

  /**
   * Declare that `child.field` holds the key of a `parent` row. Reads on
   * `child` can then include the parent as `as`, and reads on `parent` can
   * include its children as `inverse`. The child table needs an index on
   * exactly `[field]`, which loads the children.
   */
  addRelation<
    TChild extends keyof TModels & string,
    TField extends Exclude<keyof TModels[TChild]["row"], "_key"> & string,
    TAs extends string,
    TParent extends keyof TModels & string,
    TInverse extends string,
  >(relation: {
    child: TChild;
    field: TField;
    as: TAs;
    parent: TParent;
    inverse: TInverse;
  }): CRDTDatabaseBuilder<
    TSchema,
    AddRelation<
      AddRelation<TModels, TChild, TAs, { row: TModels[TParent]["row"]; many: false }>,
      TParent,
      TInverse,
      { row: TModels[TChild]["row"]; many: true }
    >
  > {
    const { child, field, as, parent, inverse } = relation;
    const index = [...(this.tables.get(child) ?? [])].find(
      ([, keys]) => keys.length === 1 && keys[0] === field,
    )?.[0];
    assert(
      index,
      `Relation ${child}.${as} needs an index on ${child} with keys ["${field}"].`,
    );

    const childRelations = this.models.get(child)!.relations;
    const parentRelations = this.models.get(parent)!.relations;
    assert(!childRelations.has(as), `Table ${child} already has a relation called ${as}.`);
    assert(
      !parentRelations.has(inverse),
      `Table ${parent} already has a relation called ${inverse}.`,
    );
    childRelations.set(as, { many: false, table: parent, field });
    parentRelations.set(inverse, { many: true, table: child, index });

    return this as any;
  }

  withCustomStorageRepository(repository: Lifecycle): CRDTDatabaseBuilder<TSchema, TModels> {
    this.lifecycle = repository;
    return this;
  }

  withCustomSync(syncManager: Sync): CRDTDatabaseBuilder<TSchema, TModels> {
    this.syncManager = syncManager;
    return this;
  }

  withClientId(clientId: string): CRDTDatabaseBuilder<TSchema, TModels> {
    this.clientId = clientId;
    return this;
  }

  withSyncHeaders(handler: SyncHeadersProvider): CRDTDatabaseBuilder<TSchema, TModels> {
    this.headersProvider = handler;
    return this;
  }

  withOnUnauthorized(handler: OnUnauthorizedHandler): CRDTDatabaseBuilder<TSchema, TModels> {
    this.onUnauthorized = handler;
    return this;
  }

  /** Build an unopened handle; callers or DatabaseClient own readiness and its lifetime. */
  build(): CRDTDatabase<TSchema, TModels> {
    // Convert Map to IndexDefinition[] for Lifecycle
    const indexDefinitions: IndexDefinition[] = [];
    for (const [tableName, indexes] of this.tables) {
      for (const [indexName, keys] of indexes) {
        indexDefinitions.push({ name: indexName, table: tableName, keys });
      }
    }

    const lifecycle = this.lifecycle || new Lifecycle(indexDefinitions);
    const clientState = new ClientState();
    const rowStore = new RowStore();
    const operationLog = new OperationLog();
    const syncManager =
      this.syncManager ||
      new Sync(clientState, rowStore, operationLog, this.headersProvider, this.onUnauthorized);
    const syncRemote = this.syncRemote || "";

    return new CRDTDatabase<TSchema, TModels>(
      this.dbName,
      this.tables,
      syncRemote,
      syncManager,
      lifecycle,
      this.clientId,
      this.localDatabaseName,
      this.models,
      this.tenantId,
      { upstreamChanges: this.upstreamChanges,
        ...(this.headersProvider ? { headers: this.headersProvider } : {}),
        ...(this.onUnauthorized ? { onUnauthorized: this.onUnauthorized } : {}) },
    );
  }
}

export function newDatabase(dbName: string): CRDTDatabaseBuilder<EmptySchema> {
  return new CRDTDatabaseBuilder(dbName);
}
