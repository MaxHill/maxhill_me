import {
  applyOperationToRow,
  CRDTOperation,
  Dot,
  ORMapRow,
  toUserRow,
  ValidKey,
} from "./crdt.ts";
import {
  CLIENT_STATE_STORE,
  Lifecycle,
  OPERATIONS_STORE,
  ROWS_STORE,
} from "./indexeddb/lifecycle.ts";
import { RowStore } from "./indexeddb/rowStore.ts";
import { OperationLog } from "./indexeddb/operationLog.ts";
import { Index, QueryCondition } from "./indexes.ts";
import { asc, Direction, resolveQueryArgs } from "./direction.ts";
import { PersistedLogicalClock } from "./persistedLogicalClock.ts";
import { ClientState } from "./indexeddb/clientState.ts";
import {
  type SourceFilter,
  SubscriptionCallbackHandler,
  TableSubscriptions,
} from "./tableSubscriptions.ts";
import { assert } from "@maxhill/stdx";
import { abortFailedTransaction } from "./utils.ts";
import type { AnyRow, Decoder, RawRow, RelationSchema, WithRelations } from "./types.ts";
import type { MutationReceipt, WriteScope } from "./writeTransaction.ts";

/**
 * How to load a relation. A `one` relation reads the row whose key is in
 * `field`. A `many` relation reads the rows of `table` whose `index` holds
 * this row's key.
 */
export type Relation =
  { many: false; table: string; field: string } | { many: true; table: string; index: string };

/** What the builder knows about a table beyond its indexes. */
export type TableModel = {
  decode?: Decoder<AnyRow> | undefined;
  relations: Map<string, Relation>;
};

export function decodeStoredRow(row: ORMapRow, model?: TableModel): AnyRow | undefined {
  const value = toUserRow(row) as AnyRow | undefined;
  return value && model?.decode ? model.decode(value as RawRow) : value;
}

/**
 * Fields to write. Writes merge into the row, so any subset of its fields is
 * enough. `_key` may be included when it matches the row key.
 */
export type WriteRow<TRow extends AnyRow> = Partial<Omit<TRow, "_key">> & { _key?: string };

type TableDependencies = {
  model: TableModel;
  /** Another table of the same database, to load relations from. */
  tableFor: (tableName: string) => Table<any, any, any, any>;
  lifecycle: Lifecycle;
  rowStore: RowStore;
  operationLog: OperationLog;
  clientId: string;
  logicalClock: PersistedLogicalClock;
  clientState: ClientState;
  tableSubscriptions: TableSubscriptions;
  writeScope?: WriteScope | undefined;
};

export class Table<
  TIndexes extends Record<string, string[]> = Record<string, string[]>,
  TRow extends AnyRow = AnyRow,
  TRelations extends Record<string, RelationSchema> = {},
  TInclude extends keyof TRelations = never,
> {
  constructor(
    private tableName: string,
    private indexes: Map<string, string[]>,
    private dependencies: TableDependencies,
    private included: string[] = [],
  ) {}

  subscribe(handler: SubscriptionCallbackHandler, source: SourceFilter = "all"): () => void {
    return this.dependencies.tableSubscriptions.subscribe(this.tableName, handler, source);
  }

  /**
   * A copy of this table whose reads embed the named relations as fields:
   * a list for a `many` relation, the row or `undefined` for a `one`.
   */
  include<TName extends Exclude<keyof TRelations, TInclude> & string>(
    ...names: TName[]
  ): Table<TIndexes, TRow, TRelations, TInclude | TName> {
    for (const name of names) {
      assert(
        this.dependencies.model.relations.has(name),
        `Table ${this.tableName} has no relation called ${name}`,
      );
    }
    return new Table(this.tableName, this.indexes, this.dependencies, [
      ...this.included,
      ...names,
    ]);
  }

  async set(rowKey: ValidKey, value: WriteRow<TRow>): Promise<MutationReceipt> {
    const { _key, ...fields } = value;
    return this.write(rowKey, (dot) => {
      assert(
        _key === undefined || _key === rowKey,
        `Cannot set _key to a different value than the row key. ` +
          `Expected '_key' to be '${rowKey}' but got '${_key}'. ` +
          `The _key field is reserved and managed automatically.`,
      );
      for (const field of Object.keys(fields)) {
        assert(
          !this.dependencies.model.relations.has(field),
          `Cannot write ${field} on table ${this.tableName}: it is a relation, not a field.`,
        );
      }
      return { type: "setRow", tableName: this.tableName, rowKey, fields, dot };
    });
  }

  async delete(rowKey: ValidKey): Promise<MutationReceipt> {
    return this.write(rowKey, (dot, row) => {
      // A local delete observes all retained writes, not only the visible winners.
      const versionVector: Record<string, number> = { ...row.tombstone?.versionVector };
      for (const fieldState of Object.values(row.fields)) {
        for (const candidate of [fieldState, ...(fieldState.contenders ?? [])]) {
          const clientId = candidate.dot.clientId;
          versionVector[clientId] = Math.max(
            versionVector[clientId] ?? 0,
            candidate.dot.version,
          );
        }
      }
      return { type: "removeRow", tableName: this.tableName, rowKey, dot, versionVector };
    });
  }

  //  ------------------------------------------------------------------------
  //  Access
  //  ------------------------------------------------------------------------
  async get(rowKey: ValidKey): Promise<WithRelations<TRow, TRelations, TInclude> | undefined> {
    const scope = this.dependencies.writeScope;
    if (scope) {
      return scope.run(
        async () =>
          decodeStoredRow(
            await this.dependencies.rowStore.getRow(scope.transaction, this.tableName, rowKey),
            this.dependencies.model,
          ) as WithRelations<TRow, TRelations, TInclude> | undefined,
      );
    }
    const tx = this.dependencies.lifecycle.transaction([ROWS_STORE], "readonly");
    const row = await this.dependencies.rowStore.getRow(tx, this.tableName, rowKey);
    for await (const result of this.read([row])) {
      return result;
    }
    return undefined;
  }

  async *query(
    conditionOrDirection: QueryCondition | Direction = { type: "all" },
    direction: Direction = asc,
  ): AsyncGenerator<WithRelations<TRow, TRelations, TInclude>, void, unknown> {
    const { condition, idbDirection } = resolveQueryArgs(conditionOrDirection, direction);
    const tx = this.dependencies.lifecycle.transaction([ROWS_STORE], "readonly");
    yield* this.read(
      this.dependencies.rowStore.query(tx, this.tableName, condition, undefined, idbDirection),
    );
  }

  index<TIndexName extends keyof TIndexes & string>(
    indexName: TIndexName,
  ): Index<WithRelations<TRow, TRelations, TInclude>> {
    assert(
      this.indexes.has(indexName),
      `Table ${this.tableName} does not have an index called ${indexName}`,
    );
    return new Index(this.tableName, indexName, this.dependencies.lifecycle, (rows) =>
      this.read(rows),
    );
  }

  //  ------------------------------------------------------------------------
  //  Private
  //  ------------------------------------------------------------------------

  /**
   * Turn stored rows into user rows, drop deleted rows and the ones the decoder
   * rejects, and embed included relations.
   */
  private async *read(
    rows: AsyncIterable<ORMapRow> | Iterable<ORMapRow>,
  ): AsyncGenerator<WithRelations<TRow, TRelations, TInclude>> {
    const decoded: AnyRow[] = [];
    for await (const stored of rows) {
      const result = decodeStoredRow(stored, this.dependencies.model);
      if (!result) {
        continue;
      }
      if (this.included.length === 0) {
        yield result as WithRelations<TRow, TRelations, TInclude>;
      } else {
        decoded.push(result);
      }
    }
    // Relations load in their own transaction. Awaiting it mid-scan would
    // let the scan's transaction commit, so it waits for the scan.
    if (decoded.length > 0) {
      yield* (await this.withRelations(decoded)) as WithRelations<TRow, TRelations, TInclude>[];
    }
  }

  /**
   * Copies of `rows` with the included relations embedded. Every relation of
   * every row loads in one transaction whose reads all go out at once.
   */
  private async withRelations(rows: AnyRow[]): Promise<AnyRow[]> {
    const { lifecycle, rowStore, model, tableFor } = this.dependencies;
    const tx = lifecycle.transaction([ROWS_STORE], "readonly");
    const results = rows.map((row) => ({ ...row }));
    await Promise.all(
      this.included.map(async (name) => {
        const relation = model.relations.get(name)!;
        const relatedModel = tableFor(relation.table).dependencies.model;
        if (relation.many) {
          const keys = rows.map((row) => row._key);
          const children = await rowStore.getRowsByIndex(tx, relation.table, relation.index, keys);
          results.forEach((result, i) => {
            const decoded = children[i]!.map((child) => decodeStoredRow(child, relatedModel));
            result[name] = decoded.filter((child) => child !== undefined);
          });
        } else {
          // Many rows often point at the same parent; read each parent once.
          const fields = rows.map((row) => row[relation.field]);
          const keys = [...new Set(fields.filter((key) => typeof key === "string"))];
          const parents = await rowStore.getRows(tx, relation.table, keys);
          const byKey = new Map(
            keys.map((key, i) => [key, parents[i] && decodeStoredRow(parents[i], relatedModel)]),
          );
          for (const result of results) {
            result[name] = byKey.get(result[relation.field]);
          }
        }
      }),
    );
    return results;
  }

  /** Apply one local operation to its row and log it as a pending mutation, atomically. */
  private async write(
    rowKey: ValidKey,
    operationFor: (dot: Dot, row: ORMapRow) => CRDTOperation,
  ): Promise<MutationReceipt> {
    const { lifecycle, rowStore, operationLog, clientState, logicalClock } = this.dependencies;
    const stage = async (tx: IDBTransaction): Promise<MutationReceipt> => {
      const row = await rowStore.getRow(tx, this.tableName, rowKey);
      const mutationID = await clientState.allocateMutationID(tx);
      const version = await logicalClock.tick(tx);
      const clientId = this.dependencies.clientId;
      const operation = operationFor({ clientId, version }, row);
      applyOperationToRow(row, operation);
      await Promise.all([
        rowStore.saveRow(tx, row),
        operationLog.saveLocalPendingOperation(tx, operation, mutationID),
      ]);
      return { clientId, mutationID };
    };
    const scope = this.dependencies.writeScope;
    if (scope) {
      return scope.run(async () => {
        const receipt = await stage(scope.transaction);
        scope.changed.add(this.tableName);
        return receipt;
      });
    }
    const tx = lifecycle.transaction(
      [CLIENT_STATE_STORE, ROWS_STORE, OPERATIONS_STORE],
      "readwrite",
    );
    try {
      const receipt = await stage(tx);
      await lifecycle.commit(tx);
      this.dependencies.tableSubscriptions.notify(this.tableName, "local");
      return receipt;
    } catch (error) {
      abortFailedTransaction(tx);
      throw error;
    }
  }
}
