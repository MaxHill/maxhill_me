import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PersistedLogicalClock } from "./persistedLogicalClock.ts";
import { Lifecycle } from "./indexeddb/lifecycle.ts";
import { ClientState } from "./indexeddb/clientState.ts";

// Suite registration groups related tests; individual tests remain line-limited.
// eslint-disable-next-line max-lines-per-function
describe("PersistedLogicalClock", () => {
  let lifecycle: Lifecycle;
  let clientState: ClientState;
  let logicalClock: PersistedLogicalClock;

  beforeEach(async () => {
    if (lifecycle?.db) {
      lifecycle.close();
    }

    await new Promise<void>((resolve, reject) => {
      const deleteRequest = indexedDB.deleteDatabase("logicalClockTest");
      deleteRequest.onsuccess = () => resolve();
      deleteRequest.onerror = () => reject(deleteRequest.error);
    });

    lifecycle = new Lifecycle();
    await lifecycle.open("logicalClockTest");
    clientState = new ClientState();
    logicalClock = new PersistedLogicalClock(clientState);
  });

  afterEach(() => {
    if (lifecycle?.db) {
      lifecycle.close();
    }
  });

  it("should tick and increment version", async () => {
    let tx = lifecycle.transaction(["clientState"], "readwrite");
    const result1 = await logicalClock.tick(tx);
    expect(result1).toEqual(0);
    await lifecycle.commit(tx);

    tx = lifecycle.transaction(["clientState"], "readwrite");
    const result2 = await logicalClock.tick(tx);
    expect(result2).toBe(1);
    await lifecycle.commit(tx);

    tx = lifecycle.transaction(["clientState"], "readwrite");
    const result3 = await logicalClock.tick(tx);
    expect(result3).toBe(2);
    await lifecycle.commit(tx);
  });

  it("should sync with a greater clock value", async () => {
    const tx = lifecycle.transaction(["clientState"], "readwrite");

    await clientState.setVersion(tx, 5);

    const newValue = await logicalClock.sync(tx, 10); // max(5,10) = 10
    expect(newValue).toBe(10);
    await lifecycle.commit(tx);

    const txRead = lifecycle.transaction(["clientState"], "readonly");
    const stored = await clientState.getVersion(txRead);
    expect(stored).toBe(10);

    await lifecycle.commit(txRead);
  });

  it("should sync with a smaller clock value", async () => {
    const tx = lifecycle.transaction(["clientState"], "readwrite");
    await clientState.setVersion(tx, 10);

    const newValue = await logicalClock.sync(tx, 5); // max(10,5) = 10
    expect(newValue).toBe(10);

    await lifecycle.commit(tx);

    const txRead = lifecycle.transaction(["clientState"], "readonly");
    const stored = await clientState.getVersion(txRead);
    expect(stored).toBe(10);

    await lifecycle.commit(txRead);
  });

  it("should enforce version >= -1 invariant in sync", async () => {
    const tx = lifecycle.transaction("clientState", "readwrite");

    // Syncing with -1 should work (initial value)
    const result1 = await logicalClock.sync(tx, -1);
    expect(result1).toBe(-1);

    // Any other should throw
    await expect(logicalClock.sync(tx, -2)).rejects.toThrow();

    await lifecycle.commit(tx);
  });
});
