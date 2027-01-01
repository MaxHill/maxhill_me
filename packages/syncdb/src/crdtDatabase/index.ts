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
import { WriteScope, type MutationReceipt, type WriteContext } from "../writeTransaction.ts";
import { assertValidDbName } from "../dbName.ts";
import { DatabaseSchema, EmptySchema, ModelSchema, RelationsOf, RowOf } from "../types.ts";
import {
  type SourceFilter,
  type SubscriptionCallbackHandler,
  TableSubscriptions,
} from "../tableSubscriptions.ts";
import { SyncRunner, type SyncHealth, type SyncOutcome } from "./syncRunner.ts";
import { joinReplica, type ReplicaSync, type SyncMember } from "./replicaSync.ts";

export type DatabaseStatus = {
  storage: "opening" | "ready" | "failed" | "closed";
  reason?: string;
  sync: SyncHealth | undefined;
};
export type ManagedSyncOptions = {
  upstreamChanges?: boolean;
  headers?: () => Promise<Record<string, string>>;
  onUnauthorized?: () => Promise<boolean>;
};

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
  private opening: Promise<this> | undefined;
  private storage: DatabaseStatus["storage"] = "opening";
  private closeReason: string | undefined;
  private readonly statusListeners = new Set<(status: DatabaseStatus) => void>();
  private runner: SyncRunner | undefined;
  private replica: ReplicaSync | undefined;
  private member: SyncMember | undefined;
  private readonly leases = new Set<() => void>();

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
    private readonly managedOptions: ManagedSyncOptions = {},
    private readonly worker = false,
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
    // Browser-driven closure retires the same effects as an explicit close.
    this.lifecycle.onClose = (reason) => { void this.close(reason); };
  }

  /** Share readiness; build a fresh handle to retry closed or failed storage. */
  open(): Promise<this> {
    if (this.syncAbort.signal.aborted) { return Promise.reject(new Error("Database closed")); }
    return this.opening ??= this.openStorage();
  }

  /** Release partially opened resources and suppress readiness if retirement won the race. */
  private async openStorage(): Promise<this> {
    try {
      await this.lifecycle.open(this.localDatabaseName);
      this.syncAbort.signal.throwIfAborted();
      await this.loadClientState();
      this.syncAbort.signal.throwIfAborted();
      this.tableSubscriptions.open();
      this.storage = "ready";
      if (this.tenantId && !this.worker) {
        this.member = { transport: this.syncManager, ...this.managedOptions,
          changed: () => this.publishStatus(), worker: () => this.createSyncWorker() };
        this.replica = joinReplica({ localName: this.localDatabaseName, remote: this.syncRemote,
          tenantId: this.tenantId, dbName: this.dbName, clientId: this.clientId }, this.member);
      }
      this.publishStatus();
      return this;
    } catch (error) {
      if (!this.syncAbort.signal.aborted) { this.storage = "failed"; }
      this.syncAbort.abort();
      this.lifecycle.close();
      this.publishStatus();
      throw error;
    }
  }

  /** Report local availability independently of the last network outcome. */
  get status(): DatabaseStatus {
    return { storage: this.storage, sync: this.replica?.runner.health ?? this.runner?.health,
      ...(this.closeReason ? { reason: this.closeReason } : {}) };
  }

  /** Observe this handle immediately; closing releases all retained observers. */
  observeStatus(listener: (status: DatabaseStatus) => void): () => void {
    if (!this.syncAbort.signal.aborted) { this.statusListeners.add(listener); }
    listener(this.status);
    // Route cleanup removes only its own observation, never the database's background work.
    return () => { this.statusListeners.delete(listener); };
  }

  /** Isolate observer failures so UI callbacks cannot interrupt storage or sync cleanup. */
  private publishStatus(): void {
    for (const listener of this.statusListeners) {
      try { listener(this.status); } catch (error) { console.error(error); }
    }
  }

  /** Lease background sync without owning storage or cancelling separately pending flushes. */
  keepSynced(): () => void {
    this.syncAbort.signal.throwIfAborted();
    const release = this.replica?.keepSynced() ?? (() => {});
    // Handle close releases only this handle's demand, leaving other callers unaffected.
    const stop = () => { release(); this.leases.delete(stop); };
    this.leases.add(stop);
    return stop;
  }

  /** Restore a client's retained denial after a browser-driven handle replacement. @internal */
  restoreSyncBlock(blocked: Extract<SyncOutcome, { kind: "blocked" }>): void {
    const runner = this.syncRunner();
    // Another live handle may already have verified access and advanced shared health.
    if (!runner.health.outcome) { runner.block(blocked); }
  }

  /** Resume only the denial the app verified, never a newer block or retired endpoint. */
  resumeSync(observed: SyncHealth | undefined): void {
    if (observed?.outcome?.kind === "blocked" &&
        this.syncRunner().health.outcome === observed.outcome) { this.syncRunner().resume(); }
  }

  /** All production sync callers share this runner, including explicit uploads and wake-ups. */
  private syncRunner(): SyncRunner {
    if (this.replica) { return this.replica.runner; }
    return this.runner ??= new SyncRunner({
      // Keep the transport below the scheduling boundary so direct sync cannot recurse.
      sync: () => this.syncOnce(),
      connect: () => () => {},
      // Publish only this handle's health; a client projects it onto the selected identity.
      changed: () => this.publishStatus(),
    });
  }

  /** Give exchanges their own storage connection so closing a UI handle cannot strand uploads. */
  private createSyncWorker() {
    const indexes = [...this.tables].flatMap(([table, definitions]) =>
      [...definitions].map(([name, keys]) => ({ table, name, keys })));
    const worker = new CRDTDatabase(this.dbName, this.tables, this.syncRemote, this.syncManager,
      new Lifecycle(indexes), this.clientId, this.localDatabaseName, this.models,
      this.tenantId, {}, true);
    return {
      // Select transport at exchange time, rather than retaining a closed caller's credentials.
      exchange: async (transport: Sync) => {
        await worker.open();
        worker.syncManager = transport;
        return worker.syncOnce();
      },
      close: () => worker.close(),
    };
  }

  flush(): Promise<SyncOutcome>;
  flush(receipt: MutationReceipt): Promise<SyncOutcome | { kind: "pending" }>;
  /** Await a covering upload without confusing a pre-copy acknowledgement with confirmation. */
  async flush(receipt?: MutationReceipt): Promise<SyncOutcome | { kind: "pending" }> {
    if (this.syncAbort.signal.aborted) { return { kind: "stopped" }; }
    let cancel!: () => void;
    // Closing this caller releases its waiter without cancelling another caller's exchange.
    const stopped = new Promise<SyncOutcome>((resolve) => {
      cancel = () => resolve({ kind: "stopped" });
      this.syncAbort.signal.addEventListener("abort", cancel, { once: true });
    });
    const outcome = await Promise.race([this.syncRunner().request(), stopped]);
    this.syncAbort.signal.removeEventListener("abort", cancel);
    if (outcome.kind === "success" && receipt &&
        (outcome.acknowledgement.clientId !== receipt.clientId ||
         outcome.acknowledgement.lastMutationID < receipt.mutationID)) {
      return { kind: "pending" };
    }
    return outcome;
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

  /** Manual sync uses the same scheduler as automatic sync; injected responses remain test-only. */
  async sync(response?: SyncResponse): Promise<{ clientId: string; lastMutationID: number }> {
    if (response) { return this.syncOnce(response); }
    const outcome = await this.flush();
    if (outcome.kind === "success") { return outcome.acknowledgement; }
    if (outcome.kind === "retryableFailure") { throw outcome.error; }
    const error = new Error("message" in outcome ? outcome.message : "Database closed");
    if (outcome.kind === "blocked") {
      error.name = outcome.reason === "accessDenied"
        ? "TENANT_ACCESS_DENIED" : "SYNC_ENDPOINT_RETIRED";
    }
    throw error;
  }

  /** Perform one exchange without owning any scheduling or lifecycle effects. */
  private async syncOnce(
    response?: SyncResponse,
  ): Promise<{ clientId: string; lastMutationID: number }> {
    this.syncAbort.signal.throwIfAborted();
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

  /** Invalidate immediately; late opens self-close. Closing retains all persisted data. */
  async close(reason = "closed"): Promise<void> {
    if (this.storage === "closed") { return; }
    this.storage = "closed";
    this.closeReason = reason;
    this.syncAbort.abort();
    for (const stop of this.leases) { stop(); }
    if (this.member) { this.replica?.leave(this.member); }
    this.runner?.stop();
    this.tableSubscriptions.close();
    this.lifecycle.close();
    this.publishStatus();
    this.statusListeners.clear();
  }
}
