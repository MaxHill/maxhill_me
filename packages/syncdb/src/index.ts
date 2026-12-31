export { CRDTDatabase } from "./crdtDatabase/index.ts";
export { DatabaseClient } from "./crdtDatabase/client.ts";
export type { DatabaseStatus } from "./crdtDatabase/index.ts";
export type { SyncHealth, SyncOutcome } from "./crdtDatabase/syncRunner.ts";
export { CRDTDatabaseBuilder, newDatabase } from "./crdtDatabase/builder.ts";
export type { MutationReceipt, WriteContext } from "./writeTransaction.ts";
export { Table } from "./table.ts";
export { above, below, between, exact, Index, type QueryCondition } from "./indexes.ts";
export { asc, desc, type Direction } from "./direction.ts";
export type { IndexDefinition } from "./indexes.ts";
export type { AnyRow, DatabaseSchema, Decoder, EmptySchema, RawRow } from "./types.ts";
export {
  isSyncError,
  type SyncError,
  SyncErrorCode,
  SyncResponseIntegrityError,
} from "./sync/errors.ts";
export type { SyncHeadersProvider } from "./sync/index.ts";
export type {
  ChangeSource,
  SourceFilter,
  SubscriptionCallbackHandler,
  TableChangeEvent,
} from "./tableSubscriptions.ts";

// Below this line is only exported for the simulator
export { Lifecycle } from "./indexeddb/lifecycle.ts";
export { ClientState } from "./indexeddb/clientState.ts";
export { RowStore } from "./indexeddb/rowStore.ts";
export { OperationLog } from "./indexeddb/operationLog.ts";
export { Sync } from "./sync/index.ts";
