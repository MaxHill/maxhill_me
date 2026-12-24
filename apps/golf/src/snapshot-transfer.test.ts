import { expect } from "@open-wc/testing";
import { newDatabase, type MutationReceipt } from "@maxhill/syncdb";

const schema = () => newDatabase("work").addTable("parents", {}).addTable("children", {});

// Test registration groups the native public API contract.
// eslint-disable-next-line max-lines-per-function
describe("native IndexedDB snapshot transactions", () => {
  it("captures snapshots and atomically skips racing transfers", async () => {
    const source = await schema()
      .withLocalDatabaseName(`source-${crypto.randomUUID()}`)
      .build()
      .open();
    const name = `destination-${crypto.randomUUID()}`;
    const a = await schema().withLocalDatabaseName(name).build().open();
    const b = await schema().withLocalDatabaseName(name).build().open();
    try {
      await source.table("parents").set("p", { title: "before" });
      await source.table("parents").set("p", { title: "captured" });
      await source.table("children").set("child", { parentId: "p", count: 8 });
      await source.table("children").set("deleted", { parentId: "p" });
      await source.table("children").delete("deleted");
      const snapshot = await source.snapshot(["parents", "children"]);
      expect(snapshot).to.deep.equal({
        parents: [{ _key: "p", title: "captured" }],
        children: [{ _key: "child", parentId: "p", count: 8 }],
      });
      const transfer = (db: typeof a) =>
        db.write(async (tx) => {
          const old = await tx.local.get<MutationReceipt>("complete");
          if (old) {
            return old;
          }
          await tx.table("parents").set("p", snapshot.parents[0]!);
          const last = await tx.table("children").set("child", snapshot.children[0]!);
          await tx.local.set("complete", last);
          return last;
        });
      const receipts = await Promise.all([transfer(a), transfer(b)]);
      expect(receipts[0]).to.deep.equal(receipts[1]);
      expect(receipts[0]!.mutationID).to.equal(2);
      await a.table("parents").set("p", { title: "newer" });
      await transfer(b);
      expect((await a.table("parents").get("p"))?.title).to.equal("newer");
      expect(await source.snapshot(["parents", "children"])).to.deep.equal(snapshot);
    } finally {
      await Promise.all([source.close(), a.close(), b.close()]);
    }
  });

  it("rolls back a late failure and publishes only committed native writes", async () => {
    const db = await schema()
      .withLocalDatabaseName(`abort-${crypto.randomUUID()}`)
      .build()
      .open();
    let notices = 0;
    const notification = new Promise<void>((resolve) =>
      db.subscribe(() => {
        notices++;
        resolve();
      }),
    );
    try {
      let failed = false;
      try {
        await db.write(async (tx) => {
          await tx.table("parents").set("p", { title: "aborted" });
          await tx.local.set("marker", true);
          expect(notices).to.equal(0);
          throw new Error("late failure");
        });
      } catch {
        failed = true;
      }
      expect(failed).to.equal(true);
      expect((await db.snapshot(["parents"])).parents).to.deep.equal([]);
      expect(await db.write((tx) => tx.local.get("marker"))).to.equal(undefined);
      expect(notices).to.equal(0);
      const receipt = await db.table("parents").set("retry", { title: "committed" });
      expect(receipt.mutationID).to.equal(1);
      await notification;
      expect(notices).to.equal(1);
    } finally {
      await db.close();
    }
  });
});
