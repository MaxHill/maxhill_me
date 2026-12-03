import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CRDTDatabase } from "./index.ts";
import { below } from "../indexes.ts";
import { desc } from "../direction.ts";
import "fake-indexeddb/auto";
import { newDatabase } from "./builder.ts";
import { Lifecycle } from "../indexeddb/lifecycle.ts";
import { RowStore } from "../indexeddb/rowStore.ts";

// Suite registration groups related tests; individual tests remain line-limited.
// eslint-disable-next-line max-lines-per-function
describe("CRDTDatabase", () => {
  const dbName = "test-crdt-query";
  let db: CRDTDatabase<{ users: { usersByAge: string[] } }>;
  let lifecycle: Lifecycle;

  beforeEach(async () => {
    lifecycle = new Lifecycle([
      {
        table: "users",
        name: "usersByAge",
        keys: ["age"],
      },
    ]);

    db = await newDatabase("test")
      .addTable("users", {
        usersByAge: ["age"],
      })
      .withCustomStorageRepository(lifecycle)
      .build()
      .open();
  });

  afterEach(async () => {
    // Delete the database to start fresh
    await new Promise<void>((resolve, reject) => {
      const deleteRequest = indexedDB.deleteDatabase(dbName);
      deleteRequest.onsuccess = () => resolve();
      deleteRequest.onerror = () => reject(deleteRequest.error);
    });

    // Clean up: close database
    if (db) {
      await db.close();
    }
  });

  // Suite registration groups related tests; individual tests remain line-limited.
  // eslint-disable-next-line max-lines-per-function
  describe("query", () => {
    it("should query rows using an index and return simplified results", async () => {
      const users = db.table("users");

      // Insert test data
      await users.setRow("u1", { age: 25, name: "Alice" });
      await users.setRow("u2", { age: 30, name: "Bob" });
      await users.setRow("u3", { age: 25, name: "Charlie" });
      await users.setRow("u4", { age: 35, name: "David" });

      // Query for users with age <= 27
      const results: any[] = [];
      for await (const row of users.index("usersByAge").query(below(27, { inclusive: true }))) {
        results.push(row);
      }

      // Assertions
      expect(results).toHaveLength(2);
      expect(results[0]).toEqual({ _key: "u1", age: 25, name: "Alice" });
      expect(results[1]).toEqual({ _key: "u3", age: 25, name: "Charlie" });

      // Verify no CRDT metadata in results
      expect(results[0]).not.toHaveProperty("dot");
      expect(results[0]).not.toHaveProperty("clientId");
      expect(results[0]).not.toHaveProperty("version");
      expect(results[0]).not.toHaveProperty("fields");
    });

    it("should iterate index in descending order when passed desc", async () => {
      const users = db.table("users");

      await users.setRow("u1", { age: 25, name: "Alice" });
      await users.setRow("u2", { age: 30, name: "Bob" });
      await users.setRow("u3", { age: 35, name: "Charlie" });
      await users.setRow("u4", { age: 40, name: "David" });

      const results: any[] = [];
      for await (const row of users.index("usersByAge").query(desc)) {
        results.push(row);
      }

      expect(results).toHaveLength(4);
      expect(results.map((r) => r.age)).toEqual([40, 35, 30, 25]);
    });

    it("should iterate index in descending order with a condition", async () => {
      const users = db.table("users");

      await users.setRow("u1", { age: 25, name: "Alice" });
      await users.setRow("u2", { age: 30, name: "Bob" });
      await users.setRow("u3", { age: 35, name: "Charlie" });
      await users.setRow("u4", { age: 40, name: "David" });

      const results: any[] = [];
      for await (const row of users
        .index("usersByAge")
        .query(below(35, { inclusive: true }), desc)) {
        results.push(row);
      }

      expect(results.map((r) => r.age)).toEqual([35, 30, 25]);
    });

    it("should iterate table in descending order when passed desc", async () => {
      const users = db.table("users");

      await users.setRow("u1", { age: 25, name: "Alice" });
      await users.setRow("u2", { age: 30, name: "Bob" });
      await users.setRow("u3", { age: 35, name: "Charlie" });

      const ascResults: any[] = [];
      for await (const row of users.query()) {
        ascResults.push(row);
      }

      const descResults: any[] = [];
      for await (const row of users.query(desc)) {
        descResults.push(row);
      }

      expect(descResults).toEqual([...ascResults].reverse());
    });
  });

  describe("_key validation", () => {
    it("should throw error when setRow _key differs from rowKey", async () => {
      await expect(db.table("users").setRow("u1", { _key: "u2", name: "Alice" })).rejects.toThrow(
        "Cannot set _key to a different value",
      );
    });

    it("should throw error when setCell targets _key field", async () => {
      await db.table("users").setRow("u1", { name: "Alice" });
      await expect(db.table("users").setField("u1", "_key", "different")).rejects.toThrow(
        "Cannot set _key field directly",
      );
    });

    it("should strip matching _key when setting row", async () => {
      // Should succeed and strip the _key
      await db.table("users").setRow("u1", { _key: "u1", name: "Alice", age: 30 });

      // Access raw storage to verify _key was stripped
      const rowStore = new RowStore();
      const tx = lifecycle.transaction(["rows"], "readonly");
      const row = await rowStore.getRow(tx, "users", "u1");

      // Verify _key is NOT in the stored fields
      expect(row.fields).not.toHaveProperty("_key");
      expect(row.fields).toHaveProperty("name");
      expect(row.fields).toHaveProperty("age");

      // Verify get() still returns _key (injected, not stored)
      const result = await db.table("users").get("u1");
      expect(result).toEqual({ _key: "u1", name: "Alice", age: 30 });
    });
  });

  describe("dbName validation", () => {
    it("should reject invalid dbName at builder construction", () => {
      expect(() => newDatabase("bad db name")).toThrow(
        "Invalid dbName: must match ^[A-Za-z0-9_-]{1,64}$",
      );
    });
  });

  it("can reopen after close and close the reopened database", async () => {
    const closeSpy = vi.spyOn(lifecycle, "close");

    await db.close();
    await db.open();
    await db.close();

    expect(closeSpy).toHaveBeenCalledTimes(2);
  });

  // Suite registration groups related tests; individual tests remain line-limited.
  // eslint-disable-next-line max-lines-per-function
  describe("subscriptions", () => {
    it("should notify subscribers when setRow is called", async () => {
      const users = db.table("users");
      const handler = vi["fn"]();

      users.subscribe(handler);

      await users.setRow("u1", { name: "Alice", age: 25 });
      await Promise.resolve();

      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler).toHaveBeenCalledWith({ table: "users", source: "local" });
    });

    it("should notify database subscribers with source local on write", async () => {
      const handler = vi["fn"]();
      db.subscribe(handler);

      await db.table("users").setRow("u1", { name: "Alice", age: 25 });
      await Promise.resolve();

      expect(handler).toHaveBeenCalledWith({ table: "users", source: "local" });
    });

    it("should filter database subscribers by source", async () => {
      const localOnly = vi["fn"]();
      const remoteOnly = vi["fn"]();
      db.subscribe(localOnly, "local");
      db.subscribe(remoteOnly, "remote");

      await db.table("users").setRow("u1", { name: "Alice", age: 25 });
      await Promise.resolve();

      expect(localOnly).toHaveBeenCalledTimes(1);
      expect(remoteOnly).toHaveBeenCalledTimes(0);
    });

    it("should notify subscribers when setField is called", async () => {
      const users = db.table("users");
      const handler = vi["fn"]();

      await users.setRow("u1", { name: "Alice", age: 25 });
      users.subscribe(handler);

      await users.setField("u1", "age", 26);
      await Promise.resolve();

      expect(handler).toHaveBeenCalledTimes(1);
    });

    it("should save setField writes as setRow operations", async () => {
      const users = db.table("users");

      await users.setField("u1", "age", 26);

      const tx = lifecycle.transaction(["operations"], "readonly");
      const operations = await new Promise<any[]>((resolve, reject) => {
        const request = tx.objectStore("operations").getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });

      expect(operations.at(-1)?.operation).toMatchObject({
        type: "setRow",
        tableName: "users",
        rowKey: "u1",
        fields: { age: 26 },
      });
      await expect(users.get("u1")).resolves.toMatchObject({ age: 26 });
    });

    it("should reject unserializable setField values", async () => {
      const users = db.table("users");

      await expect(users.setField("u1", "age", undefined)).rejects.toThrow(
        "Field value must be JSON-serializable",
      );
    });

    it("should notify subscribers when deleteRow is called", async () => {
      const users = db.table("users");
      const handler = vi["fn"]();

      await users.setRow("u1", { name: "Alice", age: 25 });
      users.subscribe(handler);

      await users.deleteRow("u1");
      await Promise.resolve();

      expect(handler).toHaveBeenCalledTimes(1);
    });

    it("should not notify after unsubscribe", async () => {
      const users = db.table("users");
      const handler = vi["fn"]();

      const unsubscribe = users.subscribe(handler);

      await users.setRow("u1", { name: "Alice", age: 25 });
      await Promise.resolve();
      expect(handler).toHaveBeenCalledTimes(1);

      unsubscribe();

      await users.setRow("u2", { name: "Bob", age: 30 });
      await Promise.resolve();
      expect(handler).toHaveBeenCalledTimes(1); // Not called again
    });
  });
});
