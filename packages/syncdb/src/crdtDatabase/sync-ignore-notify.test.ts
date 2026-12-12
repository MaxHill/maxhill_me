import { afterEach, describe, expect, it, vi } from "vitest";
import "fake-indexeddb/auto";
import { newDatabase } from "./builder.ts";
import { Lifecycle } from "../indexeddb/lifecycle.ts";
import { ClientState } from "../indexeddb/clientState.ts";
import { RowStore } from "../indexeddb/rowStore.ts";
import { OperationLog } from "../indexeddb/operationLog.ts";
import { Sync } from "../sync/index.ts";
import { SyncResponseIntegrityError } from "../sync/errors.ts";

class HashBypassSync extends Sync {
  override async validateResponseHash(): Promise<boolean> {
    return true;
  }
}

// Suite registration keeps related cases together.
// eslint-disable-next-line max-lines-per-function
describe("CRDTDatabase sync notifications", () => {
  const opened: Array<{ name: string; db: any }> = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const { name, db } of opened.splice(0)) {
      await db.close();
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
      });
    }
  });

  it("does not notify remote subscribers when stale response operations are ignored", async () => {
    const lifecycle = new Lifecycle();
    const sync = new HashBypassSync(new ClientState(), new RowStore(), new OperationLog());
    const dbName = `sync-notify-${crypto.randomUUID()}`;
    const db = await newDatabase(dbName)
      .withCustomStorageRepository(lifecycle)
      .withCustomSync(sync)
      .withClientId("c1")
      .addTable("users", {})
      .build()
      .open();

    opened.push({ name: dbName, db });

    await db.table("users").setRow("u1", { name: "local" });
    const notifications: unknown[] = [];
    db.subscribe((event) => {
      notifications.push(event);
    }, "remote");

    await db.sync({
      protocolVersion: 3,
      clientId: "c1",
      baseServerVersion: 5,
      latestServerVersion: 6,
      lastMutationID: 1,
      responseHash: "ignored",
      operations: [
        {
          type: "setRow",
          tableName: "users",
          rowKey: "remote",
          fields: { name: "should-not-apply" },
          dot: { clientId: "server", version: 10 },
          serverVersion: 6,
        },
      ],
    });

    // A later local write arrives after any event the sync sent.
    const localWrite = new Promise<void>((resolve) => db.subscribe(() => resolve(), "local"));
    await db.table("users").setRow("u2", { name: "barrier" });
    await localWrite;
    expect(notifications).toHaveLength(0);
    await expect(db.table("users").get("remote")).resolves.toBeUndefined();
  });

  it("rejects a response that fails its hash check and applies none of it", async () => {
    const dbName = `sync-hash-${crypto.randomUUID()}`;
    const db = await newDatabase(dbName)
      .withClientId("c1")
      .addTable("users", {})
      .build()
      .open();
    opened.push({ name: dbName, db });

    const sync = db.sync({
      protocolVersion: 3,
      clientId: "c1",
      baseServerVersion: 0,
      latestServerVersion: 1,
      lastMutationID: 0,
      responseHash: "not-the-hash",
      operations: [
        {
          type: "setRow",
          tableName: "users",
          rowKey: "remote",
          fields: { name: "should-not-apply" },
          dot: { clientId: "c2", version: 1 },
          serverVersion: 1,
        },
      ],
    });

    await expect(sync).rejects.toBeInstanceOf(SyncResponseIntegrityError);
    await expect(db.table("users").get("remote")).resolves.toBeUndefined();
  });
});
