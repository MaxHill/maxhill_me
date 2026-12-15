import {
  applyOperationToRow,
  CRDTOperation,
  Dot,
  isSerializable,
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
import { exact, Index, QueryCondition } from "./indexes.ts";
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

/**
 * How to load a relation. A `one` relation reads the row whose key is in
 * `field`. A `many` relation reads the rows of `table` whose `index` holds
 * this row's key.
 */
export type Relation =
  | { many: false; table: string; field: string }
  | { many: true; table: string; index: string };

/** What the builder knows about a table beyond its indexes. */
export type TableModel = { decode?: Decoder<AnyRow> | undefined; relations: Map<string, Relation> };

/** A full row to write. `_key` may be included when it matches the row key. */
export type WriteRow<TRow extends AnyRow> = Omit<TRow, "_key"> & { _key?: string };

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
};

export class Table<
  TIndexes extends Record<string, string[]> = Record<string, string[]>,
  TRow extends AnyRow = AnyRow,
  TRelations extends Record<string, RelationSchema> = {},
  TInclude extends keyof TRelations = never,
> {
  private tableName: string;
  private indexes: Map<string, string[]>;
  private dependencies: TableDependencies;
  private included: string[];
  private lifecycle: Lifecycle;
  private rowStore: RowStore;
  private operationLog: OperationLog;
  private clientId: string;
  private logicalClock: PersistedLogicalClock;
  private clientState: ClientState;
  private tableSubscriptions: TableSubscriptions;

  constructor(
    tableName: string,
    indexes: Map<string, string[]>,
    dependencies: TableDependencies,
    included: string[] = [],
  ) {
    this.tableName = tableName;
    this.indexes = indexes;
    this.dependencies = dependencies;
    this.included = included;
    this.lifecycle = dependencies.lifecycle;
    this.rowStore = dependencies.rowStore;
    this.operationLog = dependencies.operationLog;
    this.clientId = dependencies.clientId;
    this.logicalClock = dependencies.logicalClock;
    this.clientState = dependencies.clientState;
    this.tableSubscriptions = dependencies.tableSubscriptions;
  }

  subscribe(
    handler: SubscriptionCallbackHandler,
    source: SourceFilter = "all",
  ): () => void {
    return this.tableSubscriptions.subscribe(this.tableName, handler, source);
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

  async setRow(rowKey: ValidKey, value: WriteRow<TRow>): Promise<void> {
    this.assertNotRelation(Object.keys(value));
    if (value._key) {
      assert(
        value._key === rowKey,
        `Cannot set _key to a different value than the row key. ` +
          `Expected '_key' to be '${rowKey}' but got '${value._key}'. ` +
          `The _key field is reserved and managed automatically.`,
      );
    }
    // Strip _key before storing
    const { _key, ...fields } = value;

    const tx = this.lifecycle.transaction(
      [CLIENT_STATE_STORE, ROWS_STORE, OPERATIONS_STORE],
      "readwrite",
    );

    try {
      const row = await this.rowStore.getRow(tx, this.tableName, rowKey);

      const { dot, mutationID } = await this.nextMutation(tx);
      const operation: CRDTOperation = {
        type: "setRow",
        tableName: this.tableName,
        rowKey,
        fields,
        dot,
      };

      applyOperationToRow(row, operation);

      await Promise.all([
        this.rowStore.saveRow(tx, row),
        this.operationLog.saveLocalPendingOperation(tx, operation, mutationID),
      ]);
      await this.lifecycle.commit(tx);
      this.tableSubscriptions.notify(this.tableName, "local");
    } catch (error) {
      abortFailedTransaction(tx);
      throw error;
    }
  }

  async setField<TField extends Exclude<keyof TRow, "_key"> & string>(
    rowKey: ValidKey,
    field: TField,
    value: TRow[TField],
  ): Promise<void> {
    this.assertNotRelation([field]);
    assert(
      field !== "_key",
      `Cannot set _key field directly. ` +
        `The _key field is reserved and managed automatically.`,
    );
    assert(
      isSerializable(value),
      "Field value must be JSON-serializable",
    );

    const tx = this.lifecycle.transaction(
      ["clientState", "rows", "operations"],
      "readwrite",
    );

    try {
      const row = await this.rowStore.getRow(tx, this.tableName, rowKey);

      const { dot, mutationID } = await this.nextMutation(tx);
      const operation: CRDTOperation = {
        type: "setRow",
        tableName: this.tableName,
        rowKey,
        fields: { [field]: value },
        dot,
      };

      applyOperationToRow(row, operation);

      await Promise.all([
        this.rowStore.saveRow(tx, row),
        this.operationLog.saveLocalPendingOperation(tx, operation, mutationID),
      ]);
      await this.lifecycle.commit(tx);
      this.tableSubscriptions.notify(this.tableName, "local");
    } catch (error) {
      abortFailedTransaction(tx);
      throw error;
    }
  }

  async deleteRow(rowKey: ValidKey) {
    const tx = this.lifecycle.transaction(["clientState", "rows", "operations"], "readwrite");

    try {
      const row = await this.rowStore.getRow(tx, this.tableName, rowKey);

      // A local delete observes all retained writes, not only the visible winners.
      const versionVector: Record<string, number> = { ...row.tombstone?.versionVector };
      for (const fieldState of Object.values(row.fields)) {
        for (const candidate of [fieldState, ...(fieldState.contenders ?? [])]) {
          const clientId = candidate.dot.clientId;
          versionVector[clientId] = Math.max(versionVector[clientId] ?? 0, candidate.dot.version);
        }
      }

      const { dot, mutationID } = await this.nextMutation(tx);
      const operation: CRDTOperation = {
        type: "removeRow",
        tableName: this.tableName,
        rowKey,
        dot,
        versionVector,
      };

      applyOperationToRow(row, operation);

      await Promise.all([
        this.rowStore.saveRow(tx, row),
        this.operationLog.saveLocalPendingOperation(tx, operation, mutationID),
      ]);
      await this.lifecycle.commit(tx);
      this.tableSubscriptions.notify(this.tableName, "local");
    } catch (error) {
      abortFailedTransaction(tx);
      throw error;
    }
  }

  //  ------------------------------------------------------------------------
  //  Access
  //  ------------------------------------------------------------------------
  async get(rowKey: ValidKey): Promise<WithRelations<TRow, TRelations, TInclude> | undefined> {
    const tx = this.lifecycle.transaction(["rows"], "readonly");
    const row = toUserRow(await this.rowStore.getRow(tx, this.tableName, rowKey));
    if (!row) {
      return undefined;
    }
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

    const tx = this.lifecycle.transaction([ROWS_STORE], "readonly");
    const queryIterator = this.rowStore.query(
      tx,
      this.tableName,
      condition,
      undefined,
      idbDirection,
    );

    async function* userRows() {
      for await (const row of queryIterator) {
        const result = toUserRow(row);
        if (result) {
          yield result;
        }
      }
    }
    yield* this.read(userRows());
  }

  index<TIndexName extends keyof TIndexes & string>(
    indexName: TIndexName,
  ): Index<WithRelations<TRow, TRelations, TInclude>> {
    assert(
      this.indexes.has(indexName),
      `Table ${this.tableName} does not have an index called ${indexName}`,
    );
    return new Index(this.tableName, indexName, this.lifecycle, (rows) => this.read(rows));
  }

  //  ------------------------------------------------------------------------
  //  Private
  //  ------------------------------------------------------------------------

  /** Decode stored rows, drop the ones the decoder rejects, and embed included relations. */
  private async *read(
    rows: AsyncIterable<Record<string, any>> | Iterable<Record<string, any>>,
  ): AsyncGenerator<WithRelations<TRow, TRelations, TInclude>> {
    const decode = this.dependencies.model.decode;
    const decoded: AnyRow[] = [];
    for await (const row of rows) {
      const result = decode ? decode(row as RawRow) : (row as AnyRow);
      if (!result) {
        continue;
      }
      if (this.included.length === 0) {
        yield result as WithRelations<TRow, TRelations, TInclude>;
      } else {
        decoded.push(result);
      }
    }
    // Relations load in their own transactions. Awaiting those mid-scan
    // would let the scan's transaction commit, so they wait for the scan.
    for (const row of decoded) {
      yield (await this.withRelations(row)) as WithRelations<TRow, TRelations, TInclude>;
    }
  }

  private async withRelations(row: AnyRow): Promise<AnyRow> {
    const result: AnyRow = { ...row };
    for (const name of this.included) {
      const relation = this.dependencies.model.relations.get(name)!;
      const related = this.dependencies.tableFor(relation.table);
      if (relation.many) {
        const rows = [];
        for await (const child of related.index(relation.index).query(exact(row._key))) {
          rows.push(child);
        }
        result[name] = rows;
      } else {
        const key = row[relation.field];
        result[name] = typeof key === "string" ? await related.get(key) : undefined;
      }
    }
    return result;
  }

  /** Relations are read-only fields; writing one would store a copy of the related rows. */
  private assertNotRelation(fields: string[]): void {
    for (const field of fields) {
      assert(
        !this.dependencies.model.relations.has(field),
        `Cannot write ${field} on table ${this.tableName}: it is a relation, not a field.`,
      );
    }
  }

  private async nextMutation(tx: IDBTransaction): Promise<{ dot: Dot; mutationID: number }> {
    const mutationID = await this.clientState.allocateMutationID(tx);
    const version = await this.logicalClock.tick(tx);
    return { dot: { clientId: this.clientId, version }, mutationID };
  }
}
