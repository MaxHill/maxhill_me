import { afterEach, describe, expect, it, vi } from "vitest";
import "fake-indexeddb/auto";
import { newDatabase } from "./builder.ts";
import type { MutationReceipt } from "../writeTransaction.ts";

const opened: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  await Promise.all(opened.splice(0).map((db) => db.close()));
  vi.restoreAllMocks();
});
async function open(name = `atomic-${crypto.randomUUID()}`) {
  const db = await newDatabase("objects")
    .withLocalDatabaseName(name)
    .addTable("parents", {})
    .addTable("children", {})
    .build()
    .open();
  opened.push(db);
  return db;
}

// Test registration groups the public transaction contract.
// eslint-disable-next-line max-lines-per-function
describe("snapshot and atomic local writes", () => {
  it("captures materialized tables without deleted objects or local bookkeeping", async () => {
    const db = await open();
    await db.write(async (tx) => {
      await tx.table("parents").set("p", { title: "before" });
      await tx.table("parents").set("p", { title: "after" });
      await tx.table("children").set("c", { parentId: "p", count: 7 });
      await tx.table("children").set("deleted", { parentId: "p" });
      await tx.table("children").delete("deleted");
      await tx.local.set("private", { sensitive: true });
    });
    expect(await db.snapshot(["parents", "children"])).toEqual({
      parents: [{ _key: "p", title: "after" }],
      children: [{ _key: "c", parentId: "p", count: 7 }],
    });
  });

  it("rolls back rows, local markers, clock and allocated mutation IDs on failure", async () => {
    const db = await open();
    const notifications = vi.fn();
    db.subscribe(notifications);
    await expect(
      db.write(async (tx) => {
        await tx.table("parents").set("p", { title: "must roll back" });
        await tx.local.set("marker", true);
        await tx.table("children").set("c", { value: undefined });
      }),
    ).rejects.toThrow();
    expect(await db.snapshot(["parents", "children"])).toEqual({ parents: [], children: [] });
    expect(await db.write((tx) => tx.local.get("marker"))).toBeUndefined();
    expect(notifications).not.toHaveBeenCalled();
    expect((await db.table("parents").set("retry", { title: "ok" })).mutationID).toBe(1);
  });

  it("serializes marker checks across connections and skips a committed retry", async () => {
    const name = `race-${crypto.randomUUID()}`;
    const a = await open(name),
      b = await open(name);
    const add = (db: typeof a) =>
      db.write(async (tx) => {
        const previous = await tx.local.get<MutationReceipt>("transfer");
        if (previous) {
          return previous;
        }
        const receipt = await tx.table("parents").set("p", { title: "imported" });
        await tx.local.set("transfer", receipt);
        return receipt;
      });
    expect(await Promise.all([add(a), add(b)])).toEqual([
      { clientId: a.clientId, mutationID: 1 },
      { clientId: a.clientId, mutationID: 1 },
    ]);
    await a.table("parents").set("p", { title: "newer collaborator edit" });
    await add(b);
    expect(await a.table("parents").get("p")).toMatchObject({
      title: "newer collaborator edit",
    });
    expect((await a.table("parents").set("next", {})).mutationID).toBe(3);
  });

  it("queues concurrent facade calls and reads its own writes", async () => {
    const db = await open();
    const ids = await db.write(async (tx) => {
      const writes = await Promise.all([
        tx.table("parents").set("a", { n: 9 }),
        tx.table("parents").set("b", { n: 2 }),
      ]);
      expect(await tx.table("parents").get("a")).toEqual({ _key: "a", n: 9 });
      return writes.map((w) => w.mutationID);
    });
    expect(ids).toEqual([1, 2]);
  });

  it("does not start network sync for a local-only database", async () => {
    const db = await open();
    const network = vi.spyOn(globalThis, "fetch");
    await expect(db.sync()).rejects.toThrow("Local-only");
    expect(network).not.toHaveBeenCalled();
  });
});
