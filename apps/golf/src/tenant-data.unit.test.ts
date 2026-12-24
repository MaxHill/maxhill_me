import { afterEach, expect, it, vi } from "vitest";
import { newDatabase } from "@maxhill/syncdb";
import { TenantData, type AppAuth } from "../../shared/tenant-data";

const opened: Array<{ close(): Promise<void> }> = [];
let change: ((value: boolean) => void) | undefined;
afterEach(async () => {
  change?.(false);
  await Promise.all(opened.splice(0).map((db) => db.close().catch(() => {})));
  vi.restoreAllMocks();
});

function fixture() {
  let actor = "alice";
  const auth: AppAuth = {
    getStoredUserID: () => actor,
    getToken: async () => "test-token",
    onAuthChange: (callback) => {
      change = callback;
      return () => {};
    },
  };
  const prefix = crypto.randomUUID();
  const schema = () => newDatabase("work").addTable("objects", {}).addTable("metadata", {});
  const open = async (name: string) => {
    const db = await schema().withLocalDatabaseName(`${prefix}:${name}`).build().open();
    opened.push(db);
    return db;
  };
  const data = new TenantData({
    auth,
    dbName: "work",
    eligible: ["objects"],
    guest: () => open("guest"),
    build: async (name) => {
      const db = await open(name);
      vi.spyOn(db, "sync").mockImplementation(async () => {
        if (!navigator.onLine) {
          throw new Error("offline");
        }
        return { clientId: db.clientId, lastMutationID: 0 };
      });
      return db;
    },
  });
  return {
    data,
    actor: (id: string) => {
      actor = id;
      change?.(true);
    },
  };
}

it("keeps local work separate and retries the original unconfirmed snapshot", async () => {
  const { data } = fixture();
  const guest = await data.getLocal();
  expect(await data.hasLocalWork()).toBe(false);
  await guest.table("metadata").set("owner", { secret: "not transferable" });
  await guest.table("objects").set("deleted", { title: "removed" });
  await guest.table("objects").delete("deleted");
  expect(await data.hasLocalWork()).toBe(false);
  await guest.table("objects").set("id-1", { title: "captured" });
  expect(await data.hasLocalWork()).toBe(true);
  const target = await data.get("team");
  expect(await target.snapshot(["objects"])).toEqual({ objects: [] });
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await expect(data.addLocalWork("team")).rejects.toThrow("offline");
  const latest = await target.table("objects").set("id-1", { title: "newer tenant edit" });
  await guest.table("objects").set("later", { title: "saved after capture" });
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  vi.spyOn(target, "sync").mockResolvedValue({
    clientId: latest.clientId,
    lastMutationID: latest.mutationID,
  });
  expect(await data.addLocalWork("team")).toContain("uploaded");
  expect(await target.snapshot(["objects", "metadata"])).toEqual({
    objects: [{ _key: "id-1", title: "newer tenant edit" }],
    metadata: [],
  });
  expect((await guest.snapshot(["objects"])).objects).toHaveLength(2);
});

it("isolates accounts within a tenant and retains the original account replica", async () => {
  const { data, actor } = fixture();
  const alice = await data.get("team");
  const id = alice.clientId;
  await alice.table("objects").set("a", { owner: "alice" });
  actor("bob");
  const bob = await data.get("team");
  expect((await bob.snapshot(["objects"])).objects).toEqual([]);
  expect(bob.clientId).not.toBe(id);
  actor("alice");
  const returning = await data.get("team");
  expect(returning.clientId).toBe(id);
  expect(await returning.table("objects").get("a")).toEqual({ _key: "a", owner: "alice" });
});
