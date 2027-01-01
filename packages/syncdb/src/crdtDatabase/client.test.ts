import { afterEach, expect, it, vi } from "vitest";
import "fake-indexeddb/auto";
import { newDatabase } from "./builder.ts";
import { DatabaseClient } from "./client.ts";
import { Lifecycle } from "../indexeddb/lifecycle.ts";
import { Sync } from "../sync/index.ts";

const clients: DatabaseClient<any>[] = [];

/** End each account lifetime so channels and managed timers cannot leak between cases. */
afterEach(() => {
  for (const client of clients.splice(0)) { client.close(); }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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

/** Different keys stay usable together and repeated opens share the same readiness. */
it("shares readiness while preserving independently opened handles", async () => {
  const { client, build } = fixture();
  const opening = client.open("a", () => build("a"));
  expect(client.open("a", () => { throw new Error("duplicate open"); })).toBe(opening);
  const a = await opening;
  const id = a.clientId;
  const retained = a.table("objects");
  await retained.set("saved", { value: 7 });
  const b = await client.open("b", () => build("b"));
  expect(a.status.storage).toBe("ready");
  expect(await retained.get("saved")).toEqual({ _key: "saved", value: 7 });
  expect(await b.snapshot(["objects"])).toEqual({ objects: [] });
  const returning = await client.open("a", () => build("a"));
  expect(b.status.storage).toBe("ready");
  expect(returning).toBe(a);
  expect(returning.clientId).toBe(id);
  expect(await returning.table("objects").get("saved")).toEqual({ _key: "saved", value: 7 });
});

/** Cancellation must release callers even when the app's factory ignores its abort signal. */
it("releases a held factory and closes its late result after account shutdown", async () => {
  const { client, build } = fixture();
  let complete!: (database: ReturnType<typeof build>) => void;
  const factory = new Promise<ReturnType<typeof build>>((resolve) => { complete = resolve; });
  const stale = expect(client.open("a", () => factory)).rejects.toThrow("client closed");
  await Promise.resolve();
  const b = await client.open("b", () => build("b"));
  expect(b.status.storage).toBe("ready");
  client.close();
  await stale;
  const late = build("a");
  complete(late);
  await vi.waitFor(() => expect(late.status.storage).toBe("closed"));
  expect(b.status.storage).toBe("closed");
});

/** A real opening error must survive cleanup and must not permanently poison that selection. */
it("preserves open failures and retries with a fresh handle", async () => {
  const { client, build } = fixture();
  await expect(client.open("a", () => { throw new Error("storage unavailable"); }))
    .rejects.toThrow("storage unavailable");
  const a = await client.open("a", () => build("a"));
  expect(a.status.storage).toBe("ready");
  client.close();
  await expect(client.open("a", () => build("a"))).rejects.toThrow("client closed");
});

/** Another tab's schema upgrade retires the handle and permits fresh selection, preserving rows. */
it("evicts browser-closed storage and reports why the old handle closed", async () => {
  const { client, build } = fixture();
  const lifecycle = new Lifecycle();
  const a = await client.open("a", () => build("a", lifecycle));
  await a.table("objects").set("saved", { value: 23 });
  // An actual competing connection exercises IndexedDB's versionchange and blocked-open path.
  const upgraded = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(lifecycle.db!.name, lifecycle.db!.version + 1);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  upgraded.close();
  expect(a.status).toMatchObject({ storage: "closed", reason: "upgrade-required" });
  const next = await client.open("a", () => build("a"));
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
  const database = await client.open("a", () => newDatabase("work").addTable("objects", {})
    .withLocalDatabaseName(crypto.randomUUID())
    .withSyncRemote("https://sync.invalid/v4/sync", { tenantId: "a" }).build());
  expect(database.status.storage).toBe("ready");
  expect(network).not.toHaveBeenCalled();
  database.keepSynced();
  await vi.waitFor(() => expect(network).toHaveBeenCalledTimes(1));
  await database.table("objects").set("saved", { value: 9 });
  const upload = database.flush();
  client.close();
  expect(await upload).toEqual({ kind: "stopped" });
  reject(new Error("late network failure"));
  await Promise.resolve();
  expect(database.status.storage).toBe("closed");
  expect(await database.flush()).toEqual({ kind: "stopped" });
});

/** Shared work survives caller closure; the next request sees the applied cursor. */
it("keeps another handle's covering flush alive when the initiating handle closes", async () => {
  const { client: first } = fixture();
  const { client: second } = fixture();
  const localName = crypto.randomUUID();
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const cursors: number[] = [];
  // Control only the server boundary; keep request reads, watermarks and response commits real.
  vi.spyOn(Sync.prototype, "sendSyncRequest").mockImplementation(async (_url, request) => {
    cursors.push(request.lastSeenServerVersion);
    if (cursors.length === 1) { await held; }
    return { protocolVersion: 3, clientId: request.clientId,
      baseServerVersion: request.lastSeenServerVersion, latestServerVersion: 4,
      lastMutationID: request.mutations.at(-1)?.id ?? request.clientLastMutationID,
      operations: [], responseHash: "controlled-transport" };
  });
  vi.spyOn(Sync.prototype, "validateResponseHash").mockResolvedValue(true);
  const build = () => newDatabase("work").addTable("objects", {})
    .withLocalDatabaseName(localName)
    .withSyncRemote("https://sync.invalid/v4/sync", { tenantId: "team" }).build();
  const a = await first.open("team", build);
  const b = await second.open("team", build);
  const initiating = a.flush();
  await vi.waitFor(() => expect(cursors).toEqual([-1]));
  const receipt = await b.table("objects").set("saved", { value: 31 });
  const covering = b.flush(receipt);
  const stop = b.keepSynced();
  stop(); stop();
  first.close();
  expect(await initiating).toEqual({ kind: "stopped" });
  release();
  expect(await covering).toEqual({ kind: "success",
    acknowledgement: { clientId: b.clientId, lastMutationID: 1 } });
  expect(cursors).toEqual([-1, 4]);
  expect(await b.table("objects").get("saved")).toEqual({ _key: "saved", value: 31 });
});

/** Browsers without Web Locks still retain usable storage and correctly reference-count effects. */
it("releases the last lease without closing storage or disabling flush", async () => {
  vi.stubGlobal("navigator", {});
  const { client } = fixture();
  const streams: AbortSignal[] = [];
  let uploads = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    if (init?.method === "POST") { uploads++; throw new Error("offline"); }
    // A pending stream is cancelled only when background demand reaches zero.
    return new Promise<Response>((_resolve, reject) => {
      const signal = init!.signal!;
      streams.push(signal);
      signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
  });
  const database = await client.open("team", () => newDatabase("work").addTable("objects", {})
    .withLocalDatabaseName(crypto.randomUUID())
    .withSyncRemote("https://sync.invalid/v4/sync", { tenantId: "team", upstreamChanges: true })
    .build());
  expect(uploads).toBe(0);
  const stopA = database.keepSynced();
  const stopB = database.keepSynced();
  await vi.waitFor(() => expect(database.status.sync?.outcome?.kind).toBe("retryableFailure"));
  expect(streams).toHaveLength(1);
  stopA(); stopA();
  expect(streams[0]!.aborted).toBe(false);
  stopB();
  expect(streams[0]!.aborted).toBe(true);
  await database.table("objects").set("saved", { value: 17 });
  expect((await database.flush()).kind).toBe("retryableFailure");
  expect(uploads).toBe(2);
  expect(streams).toHaveLength(1);
  expect(await database.table("objects").get("saved")).toEqual({ _key: "saved", value: 17 });
});

/** Releasing a credential owner cannot bypass a definitive scope denial or retired endpoint. */
it.each(["TENANT_ACCESS_DENIED", "SYNC_ENDPOINT_RETIRED"])(
  "retains %s when the transport's caller closes during the exchange", async (name) => {
    const { client: first } = fixture();
    const { client: second } = fixture();
    const localName = crypto.randomUUID();
    let reject!: (error: Error) => void;
    const network = vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      new Promise<Response>((_resolve, fail) => { reject = fail; }));
    const build = () => newDatabase("work").addTable("objects", {})
      .withLocalDatabaseName(localName)
      .withSyncRemote("https://sync.invalid/v4/sync", { tenantId: "team" }).build();
    const remaining = await first.open("team", build);
    await second.open("team", build);
    const upload = remaining.flush();
    await vi.waitFor(() => expect(network).toHaveBeenCalledTimes(1));
    second.close();
    reject(Object.assign(new Error("scope blocked"), { name }));
    expect(await upload).toMatchObject({ kind: "blocked",
      reason: name === "TENANT_ACCESS_DENIED" ? "accessDenied" : "endpointRetired" });
    expect((await remaining.flush()).kind).toBe("blocked");
    expect(network).toHaveBeenCalledTimes(1);
    expect(remaining.status.storage).toBe("ready");
  },
);
