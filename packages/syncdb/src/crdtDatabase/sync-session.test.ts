import { afterEach, describe, expect, it, vi } from "vitest";
import "fake-indexeddb/auto";
import { newDatabase } from "./builder.ts";

describe("sync session", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("debounces local changes into one trailing sync request", async () => {
    const dbName = `sync-session-${crypto.randomUUID()}`;
    const db = await newDatabase(dbName)
      .withSyncRemote("http://example.test/v3/sync")
      .addTable("users", {})
      .build()
      .open();

    let syncCalls = 0;
    db.sync = (async () => {
      syncCalls += 1;
    }) as typeof db.sync;

    const session = db.startSyncSession({
      schedule: { intervalMs: 100_000, startupDelayMs: 100_000 },
      localChanges: { debounceMs: 20 },
      upstreamChanges: false,
    });

    await db.table("users").setRow("u1", { name: "a" });
    await db.table("users").setRow("u1", { name: "b" });
    await db.table("users").setRow("u1", { name: "c" });

    await new Promise((resolve) => setTimeout(resolve, 50));
    await session.stop();
    await db.close();

    // startup + one debounced local run
    expect(syncCalls).to.equal(2);
  });

  it("coalesces overlapping sync requests", async () => {
    const dbName = `sync-session-${crypto.randomUUID()}`;
    const db = await newDatabase(dbName)
      .withSyncRemote("http://example.test/v3/sync")
      .addTable("users", {})
      .build()
      .open();

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    let syncCalls = 0;
    db.sync = (async () => {
      syncCalls += 1;
      if (syncCalls === 1) {
        await gate;
      }
    }) as typeof db.sync;

    const session = db.startSyncSession({
      schedule: { intervalMs: 100_000, startupDelayMs: 100_000 },
      localChanges: false,
      upstreamChanges: false,
    });

    const first = session.requestSync("a");
    const second = session.requestSync("b");
    release();
    await Promise.all([first, second]);

    await session.stop();
    await db.close();
    expect(syncCalls).to.equal(2);
  });

  it("requests sync on upstream wake-up frames", async () => {
    const dbName = `sync-session-${crypto.randomUUID()}`;
    const db = await newDatabase(dbName)
      .withSyncRemote("http://example.test/v3/sync")
      .addTable("users", {})
      .build()
      .open();

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            const encoder = new TextEncoder();
            controller.enqueue(encoder.encode("event: upstreamChange\\ndata: {}\\n\\n"));
            controller.close();
          },
        }),
        {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        },
      )) as typeof fetch;

    let syncCalls = 0;
    db.sync = (async () => {
      syncCalls += 1;
    }) as typeof db.sync;

    const session = db.startSyncSession({
      schedule: { intervalMs: 100_000, startupDelayMs: 100_000 },
      localChanges: false,
      upstreamChanges: true,
    });

    await new Promise((resolve) => setTimeout(resolve, 30));
    await session.stop();
    await db.close();
    globalThis.fetch = originalFetch;

    expect(syncCalls).toBeGreaterThan(1);
  });

  it("retries close safely while sync is in flight", async () => {
    const dbName = `sync-session-${crypto.randomUUID()}`;
    const db = await newDatabase(dbName)
      .withSyncRemote("http://example.test/v3/sync")
      .addTable("users", {})
      .build()
      .open();

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    db.sync = (async () => {
      await gate;
    }) as typeof db.sync;

    const session = db.startSyncSession({
      schedule: { intervalMs: 100_000, startupDelayMs: 100_000 },
      localChanges: false,
      upstreamChanges: false,
    });

    const inFlight = session.requestSync("manual");
    const closeA = db.close();
    const closeB = db.close();

    let closed = false;
    void closeA.then(() => {
      closed = true;
    });

    await Promise.resolve();
    expect(closed).to.equal(false);

    release();
    await inFlight;
    await Promise.all([closeA, closeB]);
    expect(closed).to.equal(true);
  });
});
