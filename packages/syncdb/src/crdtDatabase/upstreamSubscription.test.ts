import { afterEach, describe, expect, it, vi } from "vitest";
import {
  parseSseEventName,
  runUpstreamSubscription,
  startUpstreamSubscription,
  SubscribeHttpError,
  subscribeUrlFromSyncUrl,
} from "./upstreamSubscription.ts";

describe("upstream-subscribe helpers", () => {
  it("builds subscribe URL from sync URL", () => {
    expect(subscribeUrlFromSyncUrl("http://localhost:3001/v4/sync", "golf", "cid-1")).toBe(
      "http://localhost:3001/subscribe/golf?clientId=cid-1",
    );
    expect(subscribeUrlFromSyncUrl("http://localhost:3001/sync", "golf", "cid-2")).toBe(
      "http://localhost:3001/subscribe/golf?clientId=cid-2",
    );
    expect(subscribeUrlFromSyncUrl("https://sync.example/sync/", "golf", "a b")).toBe(
      "https://sync.example/subscribe/golf?clientId=a+b",
    );
  });

  it("parses named SSE events and ignores comments", () => {
    expect(parseSseEventName("event: upstreamChange\ndata: {}")).toBe("upstreamChange");
    expect(parseSseEventName(": keepalive\n")).toBe("message");
    expect(parseSseEventName("data: {}\n")).toBe("message");
  });
});

// Suite registration keeps related cases together.
// oxlint-disable-next-line max-lines-per-function
describe("runUpstreamSubscription", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("dispatches upstreamChange and catch-up on open", async () => {
    const wakeUps: string[] = [];
    const catchUps: string[] = [];
    const abort = new AbortController();

    globalThis.fetch = (async () => {
      const body = sseBody([
        "event: upstreamChange\ndata: {}\n\n",
        ": keepalive\n\n",
        "event: upstreamChange\ndata: {}\n\n",
      ]);
      return new Response(body, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as typeof fetch;

    const done = runUpstreamSubscription({
      url: "http://example.test/subscribe/golf?clientId=c1",
      getHeaders: async () => ({ Authorization: "Bearer tok" }),
      onUpstreamChange: async () => {
        wakeUps.push("wake");
        if (wakeUps.length >= 2) {
          abort.abort();
        }
      },
      onCatchUp: async () => {
        catchUps.push("catch");
      },
      signal: abort.signal,
      reconnectDelayMs: 10,
    });

    await done;
    expect(catchUps.length).toBeGreaterThanOrEqual(1);
    expect(wakeUps.length).toBeGreaterThanOrEqual(2);
  });

  it("distinguishes expired credentials from membership denial and stops", async () => {
    for (const status of [401, 403]) {
      const outcomes: string[] = [];
      const abort = new AbortController();
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ error: "nope" }), {
          status,
          headers: { "Content-Type": "application/json" },
        })) as typeof fetch;

      await runUpstreamSubscription({
        url: "http://example.test/subscribe/golf?clientId=c1",
        getHeaders: async () => ({ Authorization: "Bearer tok" }),
        onUpstreamChange: async () => {},
        onUnauthorized: async () => {
          outcomes.push("expired credentials");
          return false;
        },
        onDenied: () => {
          outcomes.push("membership denied");
        },
        signal: abort.signal,
        reconnectDelayMs: 10,
      });

      expect(outcomes).toEqual([
        status === 401 ? "expired credentials" : "membership denied",
      ]);
    }
  });

  it("waits before retrying after a 401 even when onUnauthorized returns true", async () => {
    let fetchCount = 0;
    const abort = new AbortController();

    globalThis.fetch = (async () => {
      fetchCount += 1;
      return new Response(null, { status: 401 });
    }) as typeof fetch;

    setTimeout(() => abort.abort(), 100);
    await runUpstreamSubscription({
      url: "http://example.test/subscribe/golf?clientId=c1",
      getHeaders: async () => ({ Authorization: "Bearer tok" }),
      onUpstreamChange: async () => {},
      // Yield like a real token refresh, so a tight loop still lets the abort run.
      onUnauthorized: async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
        return true;
      },
      signal: abort.signal,
      reconnectDelayMs: 40,
    });

    // About 100 / 40 attempts; a tight loop makes hundreds.
    expect(fetchCount).toBeGreaterThanOrEqual(2);
    expect(fetchCount).toBeLessThanOrEqual(4);
  });

  it("backs off on 429 without tight retry loop", async () => {
    let fetchCount = 0;
    const abort = new AbortController();
    const started = Date.now();

    globalThis.fetch = (async () => {
      fetchCount += 1;
      if (fetchCount >= 2) {
        abort.abort();
      }
      return new Response(JSON.stringify({ error: "too many subscribers" }), {
        status: 429,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    await runUpstreamSubscription({
      url: "http://example.test/subscribe/golf?clientId=c1",
      getHeaders: async () => ({ Authorization: "Bearer tok" }),
      onUpstreamChange: async () => {},
      signal: abort.signal,
      reconnectDelayMs: 5,
      capacityRetryDelayMs: 40,
    });

    const elapsed = Date.now() - started;
    expect(fetchCount).toBeGreaterThanOrEqual(2);
    expect(elapsed).toBeGreaterThanOrEqual(35);
  });

  it("waits for headers instead of exiting", async () => {
    let headerCalls = 0;
    const abort = new AbortController();

    globalThis.fetch = (async () => {
      abort.abort();
      return new Response(sseBody([]), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }) as typeof fetch;

    await runUpstreamSubscription({
      url: "http://example.test/subscribe/golf?clientId=c1",
      getHeaders: async () => {
        headerCalls += 1;
        return headerCalls >= 2 ? { Authorization: "Bearer tok" } : null;
      },
      onUpstreamChange: async () => {},
      signal: abort.signal,
      tokenRetryDelayMs: 15,
      reconnectDelayMs: 5,
    });

    expect(headerCalls).toBeGreaterThanOrEqual(2);
  });

  it("exposes status on SubscribeHttpError", () => {
    const error = new SubscribeHttpError(429, "full");
    expect(error.status).toBe(429);
    expect(error.name).toBe("SubscribeHttpError");
  });
});

// Keep transport lifetime regressions isolated from the original browser cases.
// oxlint-disable-next-line max-lines-per-function
describe("upstream headers and reconnects", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("passes caller headers and allows intentionally anonymous subscriptions", async () => {
    for (const headers of [{ Authorization: "Bearer tok", "X-Tenant": "tenant" }, {}]) {
      const abort = new AbortController();
      // End each attempt immediately so only its request headers are observed.
      const fetch = vi.fn(async () => {
        abort.abort();
        return new Response(sseBody([]));
      });
      vi.stubGlobal("fetch", fetch);

      await runUpstreamSubscription({
        url: "https://example.test/subscribe/db?tenantId=tenant",
        getHeaders: async () => headers,
        onUpstreamChange: () => {},
        signal: abort.signal,
      });

      expect(fetch).toHaveBeenCalledExactlyOnceWith(
        "https://example.test/subscribe/db?tenantId=tenant",
        {
          method: "GET",
          headers: { Accept: "text/event-stream", ...headers },
          cache: "no-store",
          signal: abort.signal,
        },
      );
    }
  });

  it("does not fetch when disposed while awaiting headers", async () => {
    const abort = new AbortController();
    const headers = Promise.withResolvers<Record<string, string> | null>();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const done = runUpstreamSubscription({
      url: "https://example.test/subscribe/db",
      getHeaders: () => headers.promise,
      onUpstreamChange: () => {},
      signal: abort.signal,
    });

    abort.abort();
    headers.resolve({ Authorization: "Bearer stale" });
    await done;

    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([false, true])("stops cleanly if headers reject (aborted: %s)", async (aborted) => {
    const abort = new AbortController();
    const headers = Promise.withResolvers<Record<string, string> | null>();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const done = runUpstreamSubscription({
      url: "https://example.test/subscribe/db",
      getHeaders: () => headers.promise,
      onUpstreamChange: () => {},
      signal: abort.signal,
    });

    if (aborted) {
      abort.abort();
    }
    headers.reject(new Error("credentials unavailable"));

    await expect(done).resolves.toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(aborted ? 0 : 1);
  });

  it("catches up on open and stream end, then reconnects after the delay", async () => {
    vi.useFakeTimers();
    const abort = new AbortController();
    const fetch = vi.fn(async () => new Response(sseBody([])));
    vi.stubGlobal("fetch", fetch);
    // The third catch-up is the second stream opening.
    const onCatchUp = vi.fn(() => {
      if (onCatchUp.mock.calls.length === 3) {
        abort.abort();
      }
    });
    const done = runUpstreamSubscription({
      url: "https://example.test/subscribe/db",
      getHeaders: async () => ({}),
      onUpstreamChange: () => {},
      onCatchUp,
      signal: abort.signal,
      reconnectDelayMs: 50,
    });

    await vi.advanceTimersByTimeAsync(49);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(onCatchUp).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(onCatchUp).toHaveBeenCalledTimes(3);
  });

  it.each([401, 403, 429, 500])("preserves catch-up semantics for HTTP %s", async (status) => {
    const abort = new AbortController();
    const fetch = vi.fn(async () => new Response(null, { status }));
    vi.stubGlobal("fetch", fetch);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // Non-auth failures catch up once before a reconnect; stop there.
    const onCatchUp = vi.fn(() => abort.abort());
    const onUnauthorized = vi.fn(async () => false);
    const onDenied = vi.fn();

    await runUpstreamSubscription({
      url: "https://example.test/subscribe/db",
      getHeaders: async () => ({}),
      onUpstreamChange: () => {},
      onCatchUp,
      onUnauthorized,
      onDenied,
      signal: abort.signal,
    });

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(onCatchUp).toHaveBeenCalledTimes(status === 429 || status === 500 ? 1 : 0);
    expect(onUnauthorized).toHaveBeenCalledTimes(status === 401 ? 1 : 0);
    expect(onDenied).toHaveBeenCalledTimes(status === 403 ? 1 : 0);
  });

  it("refreshes headers after a 401 without catching up before the stream opens", async () => {
    vi.useFakeTimers();
    const abort = new AbortController();
    const getHeaders = vi.fn(async () => ({ Authorization: "Bearer old" }));
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(sseBody([])));
    vi.stubGlobal("fetch", fetch);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const onCatchUp = vi.fn(() => abort.abort());
    const done = runUpstreamSubscription({
      url: "https://example.test/subscribe/db",
      getHeaders,
      onUpstreamChange: () => {},
      onCatchUp,
      // Model refreshing the credential source rather than reusing old headers.
      onUnauthorized: async () => {
        getHeaders.mockResolvedValue({ Authorization: "Bearer fresh" });
        return true;
      },
      signal: abort.signal,
      reconnectDelayMs: 50,
    });

    await vi.advanceTimersByTimeAsync(49);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(onCatchUp).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(fetch).toHaveBeenNthCalledWith(2, expect.any(String), expect.objectContaining({
      headers: { Accept: "text/event-stream", Authorization: "Bearer fresh" },
    }));
    expect(onCatchUp).toHaveBeenCalledTimes(1);
  });
});

// Suite registration keeps leadership and cancellation cases together.
// oxlint-disable-next-line max-lines-per-function
describe("startUpstreamSubscription", () => {
  let stop: (() => void) | undefined;

  afterEach(() => {
    stop?.();
    stop = undefined;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each([{}, undefined])("falls back without locks (%s) and aborts fetch", async (navigator) => {
    vi.useFakeTimers();
    vi.stubGlobal("navigator", navigator);
    let signal: AbortSignal | undefined;
    // Keep the GET active until the disposer cancels it like the browser would.
    const fetch = vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      signal = init.signal ?? undefined;
      signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    }));
    vi.stubGlobal("fetch", fetch);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    stop = startUpstreamSubscription({
      url: "https://example.test/subscribe/db",
      lockName: "user:tenant:db:upstream",
      getHeaders: async () => ({}),
      onUpstreamChange: () => {},
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(signal?.aborted).toBe(false);
    stop();
    stop();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(signal?.aborted).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it("holds the exact supplied lock until the subscription stops", async () => {
    vi.useFakeTimers();
    let released = false;
    // The lock request settles only after its entire subscription callback settles.
    const request = vi.fn(async (_key: string, _opts: LockOptions, run: () => Promise<void>) => {
      await run();
      released = true;
    });
    vi.stubGlobal("navigator", { locks: { request } });
    const getHeaders = vi.fn(async () => null);
    stop = startUpstreamSubscription({
      url: "https://example.test/subscribe/db",
      lockName: "user:tenant:db:upstream",
      getHeaders,
      onUpstreamChange: () => {},
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledExactlyOnceWith(
      "user:tenant:db:upstream",
      { signal: expect.any(AbortSignal) },
      expect.any(Function),
    );
    expect(released).toBe(false);
    stop();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(released).toBe(true);
    expect(getHeaders).toHaveBeenCalledTimes(1);
  });

  it("cancels queued leadership without starting a subscription or leaking rejection", async () => {
    vi.useFakeTimers();
    // A queued lock never calls the transport and rejects when its signal aborts.
    const request = vi.fn((_name: string, options: LockOptions, _run: () => Promise<void>) =>
      new Promise((_resolve, reject) => {
        options.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
          once: true,
        });
      }));
    vi.stubGlobal("navigator", { locks: { request } });
    const getHeaders = vi.fn(async () => ({}));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    stop = startUpstreamSubscription({
      url: "https://example.test/subscribe/db",
      lockName: "user:tenant:db:upstream",
      getHeaders,
      onUpstreamChange: () => {},
    });

    stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(1);
    expect(getHeaders).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("releases leadership cleanly when headers reject", async () => {
    vi.useFakeTimers();
    let released = false;
    // Observe lock release when the credential provider fails before any fetch.
    const request = vi.fn(async (_key: string, _opts: LockOptions, run: () => Promise<void>) => {
      await run();
      released = true;
    });
    vi.stubGlobal("navigator", { locks: { request } });
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    stop = startUpstreamSubscription({
      url: "https://example.test/subscribe/db",
      lockName: "user:tenant:db:upstream",
      // A rejected provider must not become an unhandled background promise.
      getHeaders: async () => { throw new Error("credentials unavailable"); },
      onUpstreamChange: () => {},
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(released).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

/** Encode stream chunks so parsing and wake-up dispatch use the real reader. */
function sseBody(frames: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream({
    pull(controller) {
      if (index >= frames.length) {
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(frames[index]));
      index += 1;
    },
  });
}
