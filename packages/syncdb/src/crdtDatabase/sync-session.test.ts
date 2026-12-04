import { afterEach, describe, expect, it, vi } from "vitest";
import "fake-indexeddb/auto";
import { newDatabase } from "./builder.ts";

// Suite registration groups related tests; individual tests remain line-limited.
// eslint-disable-next-line max-lines-per-function
describe("sync session", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("debounces local changes into one trailing sync request", async () => {
    const dbName = `sync-session-${crypto.randomUUID()}`;
    const db = await newDatabase(dbName)
      .withSyncServer("http://example.test")
      .addTable("users", {})
      .build()
      .open();

    let syncCalls = 0;
    (db as any).syncInternal = async () => {
      syncCalls += 1;
      return "ok";
    };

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
      .withSyncServer("http://example.test")
      .addTable("users", {})
      .build()
      .open();

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    let syncCalls = 0;
    (db as any).syncInternal = async () => {
      syncCalls += 1;
      if (syncCalls === 1) {
        await gate;
      }
      return "ok";
    };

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
      .withSyncServer("http://example.test")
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
    (db as any).syncInternal = async () => {
      syncCalls += 1;
      return "ok";
    };

    const session = db.startSyncSession();

    await new Promise((resolve) => setTimeout(resolve, 30));
    await session.stop();
    await db.close();
    globalThis.fetch = originalFetch;

    expect(syncCalls).toBeGreaterThan(1);
  });

  it("skips sync + upstream network requests when credentials are unavailable", async () => {
    const dbName = `sync-session-${crypto.randomUUID()}`;
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const events: Array<{ type: string; status: string }> = [];

    const db = await newDatabase(dbName)
      .withSyncServer("http://example.test")
      .withSyncHeaders(async () => null)
      .addTable("users", {})
      .build()
      .open();

    await db.sync();
    const session = db.startSyncSession({
      schedule: { intervalMs: 100_000, startupDelayMs: 100_000 },
      localChanges: false,
      upstreamChanges: true,
      onEvent: (event) => {
        if (event.type === "sync") {
          events.push({ type: event.type, status: event.status });
        }
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 30));
    await session.stop();
    await db.close();

    expect(fetchSpy).toHaveBeenCalledTimes(0);
    expect(events.some((event) => event.status === "skipped")).to.equal(true);
  });

  it("uses default schedule and local-change triggers", async () => {
    const dbName = `sync-session-${crypto.randomUUID()}`;
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const intervalSpy = vi.spyOn(globalThis, "setInterval");

    const db = await newDatabase(dbName)
      .withSyncServer("http://example.test")
      .withSyncHeaders(async () => null)
      .addTable("users", {})
      .build()
      .open();
    const session = db.startSyncSession({ upstreamChanges: false });

    expect(timeoutSpy).toHaveBeenCalledWith(expect.any(Function), 500);
    expect(intervalSpy).toHaveBeenCalledWith(expect.any(Function), 120_000);
    await db.table("users").setRow("u1", { name: "a" });
    expect(timeoutSpy).toHaveBeenCalledWith(expect.any(Function), 1_000);

    await session.stop();
    await db.close();
  });

  it("allows explicit anonymous headers {} for POST and SSE", async () => {
    const dbName = `sync-session-${crypto.randomUUID()}`;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      if (init?.method === "POST") {
        return new Response(
          JSON.stringify({
            protocolVersion: 3,
            clientId: "client-test",
            baseServerVersion: 0,
            latestServerVersion: 0,
            lastMutationID: 0,
            responseHash: "hash",
            operations: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.close();
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      );
    });

    const db = await newDatabase(dbName)
      .withSyncServer("http://example.test")
      .withClientId("client-test")
      .withSyncHeaders(async () => ({}))
      .addTable("users", {})
      .build()
      .open();

    const session = db.startSyncSession({
      schedule: { intervalMs: 100_000, startupDelayMs: 100_000 },
      localChanges: false,
      upstreamChanges: true,
    });

    await new Promise((resolve) => setTimeout(resolve, 30));
    await session.stop();
    await db.close();

    const methods = fetchSpy.mock.calls.map((call) => call[1]?.method);
    expect(methods).to.include("POST");
    expect(methods).to.include("GET");

    const subscribeCall = fetchSpy.mock.calls.find((call) => call[1]?.method === "GET");
    const subscribeUrl = String(subscribeCall?.[0]);
    expect(subscribeUrl).toContain(`/subscribe/${encodeURIComponent(dbName)}`);
    expect(subscribeUrl).toContain("clientId=client-test");
  });

  it("does not emit stale terminal sync events after stop", async () => {
    const dbName = `sync-session-${crypto.randomUUID()}`;
    const db = await newDatabase(dbName)
      .withSyncServer("http://example.test")
      .addTable("users", {})
      .build()
      .open();

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    (db as any).syncInternal = async () => {
      await gate;
      return "ok";
    };

    const statuses: string[] = [];
    const session = db.startSyncSession({
      schedule: { intervalMs: 100_000, startupDelayMs: 100_000 },
      localChanges: false,
      upstreamChanges: false,
      onEvent: (event) => {
        if (event.type === "sync") {
          statuses.push(event.status);
        }
      },
    });

    const syncRequest = session.requestSync("manual");
    await Promise.resolve();
    const stopPromise = session.stop();
    release();
    await stopPromise;
    await syncRequest;
    await db.close();

    const terminalStatuses = statuses.filter((status) => status === "ok" || status === "failed");
    expect(terminalStatuses).toEqual([]);
  });

  it("retries close safely while sync is in flight", async () => {
    const dbName = `sync-session-${crypto.randomUUID()}`;
    const db = await newDatabase(dbName)
      .withSyncServer("http://example.test")
      .addTable("users", {})
      .build()
      .open();

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    (db as any).syncInternal = async () => {
      await gate;
      return "ok";
    };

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

  it("calls credentials provider once per sync attempt", async () => {
    const dbName = `sync-session-${crypto.randomUUID()}`;
    const provider = vi.fn(async () => null);
    const db = await newDatabase(dbName)
      .withSyncServer("http://example.test")
      .withSyncHeaders(provider)
      .addTable("users", {})
      .build()
      .open();

    const session = db.startSyncSession({
      schedule: { intervalMs: 100_000, startupDelayMs: 100_000 },
      localChanges: false,
      upstreamChanges: false,
    });

    await session.requestSync("manual");
    await session.stop();
    await db.close();

    expect(provider).toHaveBeenCalledTimes(2);
  });

  it("keeps reading upstream frames while upstream-open sync is in flight", async () => {
    const dbName = `sync-session-${crypto.randomUUID()}`;
    const db = await newDatabase(dbName)
      .withSyncServer("http://example.test")
      .addTable("users", {})
      .build()
      .open();

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    let syncCalls = 0;
    (db as any).syncInternal = async () => {
      syncCalls += 1;
      if (syncCalls === 1) {
        await gate;
      }
      return "ok";
    };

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

    const session = db.startSyncSession({
      schedule: { intervalMs: 100_000, startupDelayMs: 100_000 },
      localChanges: false,
      upstreamChanges: true,
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await session.stop();
    await db.close();
    globalThis.fetch = originalFetch;

    expect(syncCalls).toBeGreaterThan(1);
  });

  it("guards onEvent callback failures", async () => {
    const dbName = `sync-session-${crypto.randomUUID()}`;
    const db = await newDatabase(dbName)
      .withSyncServer("http://example.test")
      .addTable("users", {})
      .build()
      .open();

    const session = db.startSyncSession({
      schedule: { intervalMs: 100_000, startupDelayMs: 100_000 },
      localChanges: false,
      upstreamChanges: false,
      onEvent: () => {
        throw new Error("boom");
      },
    });

    await expect(session.requestSync("manual")).resolves.toBeUndefined();
    await session.stop();
    await db.close();
  });
});
