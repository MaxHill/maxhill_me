import { afterEach, describe, expect, it, vi } from "vitest";
import { Sync } from "../sync/index.ts";
import { UpstreamChangeFeed } from "./upstreamChangeFeed.ts";

function createSyncStub({
  headers,
  retryUnauthorized,
}: {
  headers: Record<string, string> | null;
  retryUnauthorized?: boolean;
}): Sync {
  return {
    buildRequestHeaders: vi.fn(async () => headers),
    retryUnauthorized: vi.fn(async () => retryUnauthorized ?? false),
  } as unknown as Sync;
}

// Suite registration groups related tests; individual tests remain line-limited.
// eslint-disable-next-line max-lines-per-function
describe("upstream change feed", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // Fetch stream setup and assertions make this test longer than the default.
  // eslint-disable-next-line max-lines-per-function
  it("keeps parsing wake-up frames while catch-up sync is in flight", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const catchupReasons: string[] = [];
    const feed = new UpstreamChangeFeed({
      syncManager: createSyncStub({ headers: {} }),
      syncServerBaseUrl: "http://example.test",
      dbName: "golf",
      clientId: "client-test",
      onConnecting: () => undefined,
      onConnected: () => undefined,
      onDisconnected: () => undefined,
      onMissingCredentials: () => undefined,
      requestCatchupSync: async (reason) => {
        catchupReasons.push(reason);
        if (reason === "upstream-open") {
          await gate;
        }
      },
    });

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            const encoder = new TextEncoder();
            controller.enqueue(encoder.encode("event: upstreamChange\ndata: {}\n\n"));
            controller.enqueue(encoder.encode("event: upstreamChange\ndata: {}\n\n"));
            controller.close();
          },
        }),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      )) as typeof fetch;

    feed.start();
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await feed.stop();
    globalThis.fetch = originalFetch;

    expect(catchupReasons.filter((reason) => reason === "upstream-change").length).toBe(2);
  });

  it("handles 429 with catch-up sync and longer backoff", async () => {
    vi.useFakeTimers();

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response("capacity", { status: 429 }));

    const disconnectedErrors: string[] = [];
    const catchupReasons: string[] = [];
    const feed = new UpstreamChangeFeed({
      syncManager: createSyncStub({ headers: {} }),
      syncServerBaseUrl: "http://example.test",
      dbName: "golf",
      clientId: "client-test",
      onConnecting: () => undefined,
      onConnected: () => undefined,
      onDisconnected: (error) => {
        disconnectedErrors.push(error);
      },
      onMissingCredentials: () => undefined,
      requestCatchupSync: async (reason) => {
        catchupReasons.push(reason);
      },
    });

    feed.start();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(disconnectedErrors).toContain("capacity");
    expect(catchupReasons).toContain("upstream-reconnect");

    await vi.advanceTimersByTimeAsync(29_000);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    await feed.stop();
  });
});
