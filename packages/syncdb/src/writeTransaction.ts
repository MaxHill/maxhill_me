import { promisifyIDBRequest } from "@maxhill/stdx";
import { CLIENT_STATE_STORE } from "./indexeddb/lifecycle.ts";
import { abortFailedTransaction } from "./utils.ts";
import type { Table } from "./table.ts";
import type { DatabaseSchema, ModelSchema, RowOf } from "./types.ts";

export type MutationReceipt = { clientId: string; mutationID: number };

/** Transaction-bound methods only; no queries, sync, or outside asynchronous work. */
export type WriteContext<S extends DatabaseSchema, M extends ModelSchema> = {
  table<K extends keyof S & string>(
    name: K,
  ): Pick<Table<S[K], RowOf<M, K>>, "get" | "set" | "delete">;
  /** App-owned, local-only metadata. Keys cannot collide with engine state. */
  local: {
    get<T>(key: string): Promise<T | undefined>;
    set(key: string, value: unknown): Promise<void>;
    delete(key: string): Promise<void>;
  };
};

/** Owns staging, not commit. Queueing also serializes clock/ID allocation. */
export class WriteScope {
  readonly changed = new Set<string>();
  private accepting = true;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(readonly transaction: IDBTransaction) {}

  run<T>(operation: () => Promise<T>): Promise<T> {
    if (!this.accepting) {
      return Promise.reject(new Error("Write scope is closed"));
    }
    const result = this.tail.then(operation);
    this.tail = result;
    void result.catch(() => abortFailedTransaction(this.transaction));
    return result;
  }

  seal(): void {
    this.accepting = false;
  }
  async drain(): Promise<void> {
    await this.tail;
  }

  readonly local = {
    get: <T>(key: string): Promise<T | undefined> =>
      this.run(() =>
        promisifyIDBRequest(
          this.transaction.objectStore(CLIENT_STATE_STORE).get(["app", key]),
        ),
      ),
    set: (key: string, value: unknown): Promise<void> =>
      this.run(async () => {
        await promisifyIDBRequest(
          this.transaction.objectStore(CLIENT_STATE_STORE).put(value, ["app", key]),
        );
      }),
    delete: (key: string): Promise<void> =>
      this.run(async () => {
        await promisifyIDBRequest(
          this.transaction.objectStore(CLIENT_STATE_STORE).delete(["app", key]),
        );
      }),
  };
}
