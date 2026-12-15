import { assert, promisifyIDBRequest } from "@maxhill/stdx";
import { CLIENT_STATE_STORE } from "./lifecycle.ts";

const LAST_SEEN_SERVER_VERSION = "lastSeenServerVersion";
const CLIENT_ID = "clientId";
const LOGICAL_CLOCK = "logicalClock";
const LAST_MUTATION_ID = "lastMutationID";
const LAST_GENERATED_MUTATION_ID = "lastGeneratedMutationID";

export class ClientState {
  async getClientState(
    tx: IDBTransaction,
  ): Promise<{
    clientId: string;
    lastSeenServerVersion: number;
    lastMutationID: number;
    lastGeneratedMutationID: number;
  }> {
    const store = tx.objectStore(CLIENT_STATE_STORE);
    const state = {
      clientId: await promisifyIDBRequest(store.get(CLIENT_ID)),
      lastSeenServerVersion: await promisifyIDBRequest(store.get(LAST_SEEN_SERVER_VERSION)),
      lastMutationID: await promisifyIDBRequest(store.get(LAST_MUTATION_ID)),
      lastGeneratedMutationID: await promisifyIDBRequest(store.get(LAST_GENERATED_MUTATION_ID)),
    };
    assert(
      Number.isSafeInteger(state.lastMutationID) && state.lastMutationID >= 0,
      "Invalid acknowledged mutation frontier",
    );
    assert(
      Number.isSafeInteger(state.lastGeneratedMutationID) &&
        state.lastGeneratedMutationID >= state.lastMutationID,
      "Invalid generated mutation frontier",
    );
    return state;
  }

  async saveClientId(tx: IDBTransaction, clientId: string): Promise<void> {
    await promisifyIDBRequest(tx.objectStore(CLIENT_STATE_STORE).put(clientId, CLIENT_ID));
  }

  async saveServerVersion(tx: IDBTransaction, newServerVersion: number): Promise<void> {
    await promisifyIDBRequest(
      tx.objectStore(CLIENT_STATE_STORE).put(newServerVersion, LAST_SEEN_SERVER_VERSION),
    );
  }

  async setLastMutationID(tx: IDBTransaction, mutationID: number): Promise<void> {
    const store = tx.objectStore(CLIENT_STATE_STORE);
    const current = await promisifyIDBRequest<number>(store.get(LAST_MUTATION_ID));
    const generated = await promisifyIDBRequest<number>(store.get(LAST_GENERATED_MUTATION_ID));
    assert(
      Number.isSafeInteger(mutationID) && mutationID >= current && mutationID <= generated,
      "Invalid acknowledged mutation frontier",
    );
    await promisifyIDBRequest(store.put(mutationID, LAST_MUTATION_ID));
  }

  async allocateMutationID(tx: IDBTransaction): Promise<number> {
    const store = tx.objectStore(CLIENT_STATE_STORE);
    const current = await promisifyIDBRequest<number>(store.get(LAST_GENERATED_MUTATION_ID));
    const next = current + 1;
    assert(
      Number.isSafeInteger(current) && current >= 0 && Number.isSafeInteger(next),
      "Mutation ID must remain a safe integer",
    );
    await promisifyIDBRequest(store.put(next, LAST_GENERATED_MUTATION_ID));
    return next;
  }

  async getVersion(tx: IDBTransaction): Promise<number> {
    const store = tx.objectStore(CLIENT_STATE_STORE);
    const version = await promisifyIDBRequest(store.get(LOGICAL_CLOCK));
    assert(
      Number.isSafeInteger(version) && version >= -1,
      `Logical clock must be a safe integer of at least -1. Got: ${version}`,
    );
    return version;
  }

  async setVersion(tx: IDBTransaction, version: number): Promise<void> {
    await promisifyIDBRequest(tx.objectStore(CLIENT_STATE_STORE).put(version, LOGICAL_CLOCK));
  }
}
