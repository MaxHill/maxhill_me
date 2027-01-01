import { expect, waitUntil } from "@open-wc/testing";
import { DatabaseClient, newDatabase } from "@maxhill/syncdb";
import { ControlledSync } from "./tenant-sync.fixture";

/** Independent handles share one stream and the coordinator survives either caller closing. */
it("shares background demand without tying the stream to one caller", async () => {
  const originalFetch = globalThis.fetch;
  const first = new DatabaseClient();
  const second = new DatabaseClient();
  const localName = `upstream-browser-${crypto.randomUUID()}`;
  let streams = 0;
  // Model a live stream that ends only when the library cancels its lifetime.
  globalThis.fetch = async (_input, init) => {
    streams++;
    const body = new ReadableStream<Uint8Array>({
      // Fetch normally cancels its body on abort; this controlled response does the same.
      start(controller) {
        init?.signal?.addEventListener("abort", () => controller.error(new Error("aborted")),
          { once: true });
      },
    });
    return new Response(body);
  };
  // Keep actual database open/close, scheduling and locking; control only the server transport.
  const build = () => newDatabase("work").addTable("objects", {})
    .withLocalDatabaseName(localName)
    .withSyncRemote("https://sync.invalid/v4/sync", { tenantId: "team", upstreamChanges: true })
    .withCustomSync(new ControlledSync(async (request) => ({
      clientId: request.clientId, lastMutationID: request.clientLastMutationID,
    }))).build();
  try {
    const a = await first.open("team", build);
    const b = await second.open("team", build);
    expect(a.clientId).to.equal(b.clientId);
    expect(streams).to.equal(0);
    const stopA = a.keepSynced();
    const stopB = b.keepSynced();
    await waitUntil(() => streams === 1);
    // A completed sync and a browser turn allow a second unguarded stream to expose itself.
    await b.flush();
    expect(streams).to.equal(1);
    first.close();
    await b.flush();
    expect(streams).to.equal(1);
    stopA();
    stopB();
    await b.table("objects").set("retained", { value: 42 });
    expect(await b.table("objects").get("retained"))
      .to.deep.equal({ _key: "retained", value: 42 });
    b.keepSynced();
    await waitUntil(() => streams === 2);
    expect(b.status.storage).to.equal("ready");
  } finally {
    first.close();
    second.close();
    globalThis.fetch = originalFetch;
  }
});

/** Separate module registries model independent tab coordinators while using real browser locks. */
async function independentLibrary(): Promise<typeof import("@maxhill/syncdb")> {
  const url = new URL("../node_modules/@maxhill/syncdb/dist/index.js", import.meta.url);
  url.searchParams.set("instance", crypto.randomUUID());
  return import(url.href);
}

/** A second coordinator must read its request only after the previous response commits. */
it("locks the complete exchange across independent coordinators", async () => {
  const other = await independentLibrary();
  const first = new DatabaseClient();
  const second = new other.DatabaseClient();
  const localName = `exchange-browser-${crypto.randomUUID()}`;
  const requests: number[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const transport = new ControlledSync(async (request) => {
    requests.push(request.clientLastMutationID);
    if (requests.length === 1) { await held; }
    return { clientId: request.clientId,
      lastMutationID: request.mutations.at(-1)?.id ?? request.clientLastMutationID };
  });
  const build = (factory: typeof newDatabase) => factory("work").addTable("objects", {})
    .withLocalDatabaseName(localName).withCustomSync(transport)
    .withSyncRemote("https://sync.invalid/v4/sync", { tenantId: "team" }).build();
  try {
    const a = await first.open("team", () => build(newDatabase));
    const b = await second.open("team", () => build(other.newDatabase));
    await a.table("objects").set("saved", { value: 8 });
    const uploadA = a.flush();
    await waitUntil(() => requests.length === 1);
    const uploadB = b.flush();
    // Wait for the actual second lock request, rather than assuming a timer means it queued.
    await waitUntil(async () => (await navigator.locks.query()).pending?.some((lock) =>
      lock.name === `syncdb:${localName}:exchange`) ?? false);
    expect(requests).to.deep.equal([0]);
    release();
    expect((await uploadA).kind).to.equal("success");
    expect((await uploadB).kind).to.equal("success");
    expect(requests).to.deep.equal([0, 1]);
    expect(await b.table("objects").get("saved")).to.deep.equal({ _key: "saved", value: 8 });
  } finally {
    release(); first.close(); second.close();
  }
});

/** Background leadership moves without closing either tab's independent local storage. */
it("hands background leadership to another coordinator after its last lease ends", async () => {
  const other = await independentLibrary();
  const first = new DatabaseClient();
  const second = new other.DatabaseClient();
  const localName = `leadership-browser-${crypto.randomUUID()}`;
  let initial = 0, successor = 0;
  const build = (factory: typeof newDatabase, wake: () => void) => factory("work")
    .addTable("objects", {}).withLocalDatabaseName(localName)
    .withSyncRemote("https://sync.invalid/v4/sync", { tenantId: "team" })
    .withCustomSync(new ControlledSync(async (request) => {
      wake();
      return { clientId: request.clientId, lastMutationID: request.clientLastMutationID };
    })).build();
  try {
    const a = await first.open("team", () => build(newDatabase, () => initial++));
    const b = await second.open("team", () => build(other.newDatabase, () => successor++));
    const stopA = a.keepSynced();
    await waitUntil(() => initial > 0);
    const stopWaiting = b.keepSynced();
    await waitUntil(async () => (await navigator.locks.query()).pending?.some((lock) =>
      lock.name === `syncdb:${localName}:background`) ?? false);
    stopWaiting();
    await waitUntil(async () => !(await navigator.locks.query()).pending?.some((lock) =>
      lock.name === `syncdb:${localName}:background`));
    expect(successor).to.equal(0);
    // Explicit work does not need the background leadership lock or a leader RPC.
    expect((await b.flush()).kind).to.equal("success");
    expect(successor).to.equal(1);
    b.keepSynced();
    stopA(); stopA();
    await waitUntil(() => successor === 2);
    expect(a.status.storage).to.equal("ready");
    expect(b.status.storage).to.equal("ready");
  } finally { first.close(); second.close(); }
});
