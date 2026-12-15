import { assert, promisifyIDBRequest } from "@maxhill/stdx";
import { ORMapRow, ROW_KEY, TABLE_NAME, ValidKey } from "../crdt.ts";
import { createIndexName, QueryCondition, queryToIDBRange } from "../indexes.ts";
import { asyncCursorIterator } from "../utils.ts";
import { ROWS_STORE } from "./lifecycle.ts";

export class RowStore {
  async saveRow(tx: IDBTransaction, row: ORMapRow): Promise<void> {
    assert(row?.fields, "Row must have fields when saving a row");
    assert(row[TABLE_NAME], "table name must be set when saving row");
    assert(row[ROW_KEY], "row key must be set when saving row");

    const store = tx.objectStore(ROWS_STORE);

    // TODO: Move business logic to CRDTDatabase
    if (Object.keys(row.fields).length > 0 || row.tombstone) {
      await promisifyIDBRequest(store.put(row));
    } else {
      await promisifyIDBRequest(store.delete([row[TABLE_NAME], row[ROW_KEY] as IDBValidKey]));
    }
  }

  async getRow(tx: IDBTransaction, tableName: string, rowKey: ValidKey): Promise<ORMapRow> {
    assert(tableName, "tableName must be set when getting row");
    assert(rowKey, "RowKey must be set when getting Row");

    const store = tx.objectStore(ROWS_STORE);
    const result = await promisifyIDBRequest(store.get([tableName, rowKey as IDBValidKey]));

    return result ?? { [TABLE_NAME]: tableName, [ROW_KEY]: rowKey, fields: {} };
  }

  // Preserve the existing positional public API for callers.
  // eslint-disable-next-line max-params
  query(
    tx: IDBTransaction,
    table: string,
    query: QueryCondition,
    indexName?: string,
    direction: IDBCursorDirection = "next",
  ): AsyncIterableIterator<ORMapRow> {
    let source: IDBObjectStore | IDBIndex = tx.objectStore(ROWS_STORE);
    if (indexName) {
      source = source.index(createIndexName(table, indexName));
    }
    const cursorRequest = source.openCursor(queryToIDBRange(table, query), direction);
    return asyncCursorIterator<ORMapRow>(cursorRequest);
  }
}
