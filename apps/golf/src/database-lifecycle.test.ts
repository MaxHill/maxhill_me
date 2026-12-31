import { expect, waitUntil } from "@open-wc/testing";
import { DatabaseClient, newDatabase } from "@maxhill/syncdb";
import { ControlledSync } from "./tenant-sync.fixture";

/** Browser locks must transfer the library-owned upstream stream when its current owner closes. */
it("hands upstream leadership to another owner of the same persisted replica", async () => {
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
    const a = await first.select("team", build);
    const b = await second.select("team", build);
    expect(a.clientId).to.equal(b.clientId);
    await waitUntil(() => streams === 1);
    // A completed sync and a browser turn allow a second unguarded stream to expose itself.
    await b.flush();
    expect(streams).to.equal(1);
    first.close();
    await waitUntil(() => streams === 2);
    expect(b.status.storage).to.equal("ready");
  } finally {
    first.close();
    second.close();
    globalThis.fetch = originalFetch;
  }
});
