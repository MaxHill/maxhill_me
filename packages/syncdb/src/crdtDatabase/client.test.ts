import { afterEach, expect, it, vi } from "vitest";
import "fake-indexeddb/auto";
import { newDatabase } from "./builder.ts";
import { DatabaseClient } from "./client.ts";
import { Lifecycle } from "../indexeddb/lifecycle.ts";

const clients: DatabaseClient<any>[] = [];

/** End each account lifetime so channels and managed timers cannot leak between cases. */
afterEach(() => {
  for (const client of clients.splice(0)) { client.close(); }
  vi.restoreAllMocks();
});

/** Isolate persisted stores while giving repeated selections the same durable identity. */
function fixture() {
  const prefix = crypto.randomUUID();
  const build = (key: string, lifecycle = new Lifecycle()) =>
    newDatabase("work").addTable("objects", {})
      .withLocalDatabaseName(`${prefix}:${key}`).withCustomStorageRepository(lifecycle).build();
  const client = new DatabaseClient<ReturnType<typeof build>>();
  clients.push(client);
  return { client, build };
}

/** Competing selection closes old handles, while returning to the scope preserves its disk copy. */
it("shares readiness and selects one handle while preserving inactive data", async () => {
  const { client, build } = fixture();
  const opening = client.select("a", () => build("a"));
  expect(client.select("a", () => { throw new Error("duplicate open"); })).toBe(opening);
  const a = await opening;
  const id = a.clientId;
  const retained = a.table("objects");
  await retained.set("saved", { value: 7 });
  const b = await client.select("b", () => build("b"));
  expect(a.status.storage).toBe("closed");
  await expect(retained.get("saved")).rejects.toThrow("not initialized");
  expect(await b.snapshot(["objects"])).toEqual({ objects: [] });
  const returning = await client.select("a", () => build("a"));
  expect(b.status.storage).toBe("closed");
  expect(returning).not.toBe(a);
  expect(returning.clientId).toBe(id);
  expect(await returning.table("objects").get("saved")).toEqual({ _key: "saved", value: 7 });
});

/** Cancellation must release callers even when the app's factory ignores its abort signal. */
it("releases a held factory and closes its late result after selection changes", async () => {
  const { client, build } = fixture();
  let complete!: (database: ReturnType<typeof build>) => void;
  const factory = new Promise<ReturnType<typeof build>>((resolve) => { complete = resolve; });
  const stale = expect(client.select("a", () => factory)).rejects.toThrow("selection changed");
  await Promise.resolve();
  const b = await client.select("b", () => build("b"));
  await stale;
  const late = build("a");
  complete(late);
  await vi.waitFor(() => expect(late.status.storage).toBe("closed"));
  expect(await client.select("b", () => build("b"))).toBe(b);
  expect(b.status.storage).toBe("ready");
});

/** A real opening error must survive cleanup and must not permanently poison that selection. */
it("preserves open failures and retries with a fresh handle", async () => {
  const { client, build } = fixture();
  await expect(client.select("a", () => { throw new Error("storage unavailable"); }))
    .rejects.toThrow("storage unavailable");
  const a = await client.select("a", () => build("a"));
  expect(a.status.storage).toBe("ready");
  client.close();
  await expect(client.select("a", () => build("a"))).rejects.toThrow("client closed");
});

/** An import destination lives only for its operation, separate from the visible workspace. */
it("closes temporary destinations without retiring visible data", async () => {
  const { client, build } = fixture();
  const visible = await client.select("a", () => build("a"));
  const imported = await client.withDatabase("b", () => build("b"), async (destination) => {
    await destination.table("objects").set("copy", { value: 19 });
    return destination;
  });
  expect(imported.status.storage).toBe("closed");
  expect(await client.select("a", () => build("a"))).toBe(visible);
  await expect(client.withDatabase("b", () => build("b"), async (destination) => {
    expect(await destination.table("objects").get("copy")).toEqual({ _key: "copy", value: 19 });
    throw new Error("upload unavailable");
  })).rejects.toThrow("upload unavailable");
  expect(visible.status.storage).toBe("ready");
});

/** Another tab's schema upgrade retires the handle and permits fresh selection, preserving rows. */
it("evicts browser-closed storage and reports why the old handle closed", async () => {
  const { client, build } = fixture();
  const lifecycle = new Lifecycle();
  const a = await client.select("a", () => build("a", lifecycle));
  await a.table("objects").set("saved", { value: 23 });
  // An actual competing connection exercises IndexedDB's versionchange and blocked-open path.
  const upgraded = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(lifecycle.db!.name, lifecycle.db!.version + 1);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  upgraded.close();
  expect(a.status).toMatchObject({ storage: "closed", reason: "upgrade-required" });
  const next = await client.select("a", () => build("a"));
  expect(next).not.toBe(a);
  expect(next.status.storage).toBe("ready");
  expect(await next.table("objects").get("saved")).toEqual({ _key: "saved", value: 23 });
});

/** Readiness is local; an unresponsive server must neither hold startup nor prevent shutdown. */
it("opens offline and releases flush callers before a held upload finishes", async () => {
  const { client } = fixture();
  let reject!: (error: Error) => void;
  const network = vi.spyOn(globalThis, "fetch").mockImplementation(() =>
    new Promise<Response>((_resolve, fail) => { reject = fail; }));
  const database = await client.select("a", () => newDatabase("work").addTable("objects", {})
    .withLocalDatabaseName(crypto.randomUUID())
    .withSyncRemote("https://sync.invalid/v4/sync", { tenantId: "a" }).build());
  expect(database.status.storage).toBe("ready");
  await vi.waitFor(() => expect(network).toHaveBeenCalledTimes(1));
  await database.table("objects").set("saved", { value: 9 });
  const upload = database.flush();
  await client.select(null);
  expect(await upload).toEqual({ kind: "stopped" });
  reject(new Error("late network failure"));
  await Promise.resolve();
  expect(database.status.storage).toBe("closed");
  expect(await database.flush()).toEqual({ kind: "stopped" });
});
