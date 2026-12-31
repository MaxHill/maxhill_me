/**
 * Subscribe to server upstream-change wake-ups (SSE) and invoke a callback.
 * Uses fetch so callers can supply authentication headers.
 */

export type UpstreamSubscribeOptions = {
  /** e.g. http://localhost:3001/subscribe/golf?clientId=… */
  url: string;
  /** Null waits for credentials; an empty record intentionally subscribes anonymously. */
  getHeaders: () => Promise<Record<string, string> | null>;
  /** Wake the sync runner without blocking the stream reader. */
  onUpstreamChange: () => void | Promise<void>;
  /**
   * Called after a stream opens and after it ends (before reconnect).
   * Use for a catch-up sync — missed wake-ups are not replayed by the server.
   */
  onCatchUp?: () => void | Promise<void>;
  /**
   * After HTTP 401: refresh credentials and return true to retry after
   * `reconnectDelayMs`, or false to stop the subscription (e.g. after logout).
   */
  onUnauthorized?: () => Promise<boolean>;
  /** Membership denial is permanent until the app explicitly reopens the scope. */
  onDenied?: () => void;
  signal: AbortSignal;
  /** Delay before reconnect after a drop (ms). */
  reconnectDelayMs?: number;
  /** Delay while waiting for authentication headers (ms). */
  tokenRetryDelayMs?: number;
  /** Delay after HTTP 429 capacity (ms). */
  capacityRetryDelayMs?: number;
};

export class SubscribeHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "SubscribeHttpError";
    this.status = status;
  }
}

/** Build subscribe URL from the existing POST /vN/sync base URL. */
export function subscribeUrlFromSyncUrl(
  syncUrl: string,
  dbName: string,
  clientId: string,
): string {
  const base = syncUrl.replace(/\/(?:v\d+\/)?sync\/?$/, "");
  const url = new URL(`${base}/subscribe/${encodeURIComponent(dbName)}`);
  url.searchParams.set("clientId", clientId);
  return url.toString();
}

/**
 * Run until `signal` aborts. Reconnects on stream end / network error.
 * If headers are not available yet, waits and retries (login may happen later).
 */
export async function runUpstreamSubscription(
  options: UpstreamSubscribeOptions,
): Promise<void> {
  const reconnectDelayMs = options.reconnectDelayMs ?? 2_000;
  const tokenRetryDelayMs = options.tokenRetryDelayMs ?? 3_000;
  const capacityRetryDelayMs = options.capacityRetryDelayMs ?? 30_000;

  while (!options.signal.aborted) {
    let headers: Record<string, string> | null;
    try {
      headers = await options.getHeaders();
    } catch (error) {
      if (!options.signal.aborted) {
        console.warn("Upstream subscription credentials failed", error);
      }
      return;
    }
    if (options.signal.aborted) {
      return;
    }
    if (headers === null) {
      await sleep(tokenRetryDelayMs, options.signal);
      continue;
    }

    try {
      await openUpstreamStream({ ...options, headers });
    } catch (error) {
      if (options.signal.aborted) {
        return;
      }

      if (error instanceof SubscribeHttpError) {
        if (error.status === 403) {
          options.onDenied?.();
          return;
        }
        if (error.status === 401) {
          console.warn("Upstream subscribe unauthorized", error.message);
          const shouldRetry = options.onUnauthorized ? await options.onUnauthorized() : false;
          if (!shouldRetry || options.signal.aborted) {
            return;
          }
          // Retry with refreshed credentials after a pause, so a server that
          // keeps rejecting it is not hit in a tight loop. No catch-up until
          // the stream opens.
          await sleep(reconnectDelayMs, options.signal);
          continue;
        }

        if (error.status === 429) {
          console.warn("Upstream subscribe at capacity; backing off", error.message);
          await catchUp(options);
          await sleep(capacityRetryDelayMs, options.signal);
          continue;
        }
      }

      console.warn("Upstream subscribe failed; will retry", error);
    }

    // Stream dropped or non-auth failure — pull once before waiting to reconnect.
    if (!options.signal.aborted && options.onCatchUp) {
      await catchUp(options);
    }

    await sleep(reconnectDelayMs, options.signal);
  }
}

export type StartUpstreamSubscriptionOptions = Omit<UpstreamSubscribeOptions, "signal"> & {
  /** Exclusive browser lock name, already scoped to this local database. */
  lockName: string;
};

/** Own cancellation and cross-tab leadership until the returned disposer is called. */
export function startUpstreamSubscription(options: StartUpstreamSubscriptionOptions): () => void {
  const abort = new AbortController();
  // Hold leadership for the entire reconnect loop, not just one fetch.
  const run = () => runUpstreamSubscription({ ...options, signal: abort.signal });
  // Catch setup and callback failures as well as queued-lock cancellation.
  const start = async () => {
    if (typeof navigator !== "undefined" && navigator.locks) {
      await navigator.locks.request(options.lockName, { signal: abort.signal }, run);
    } else {
      await run();
    }
  };
  void start().catch((error) => {
    if (!abort.signal.aborted) {
      console.warn("Upstream subscription stopped", error);
    }
  });
  // Aborting also removes a pending lock request and cancels reconnect delays.
  return () => abort.abort();
}

/** Keep a failed catch-up from terminating reconnect attempts. */
async function catchUp(options: UpstreamSubscribeOptions): Promise<void> {
  try {
    await options.onCatchUp?.();
  } catch (error) {
    console.warn("Upstream catch-up sync failed", error);
  }
}

/** Open an authenticated or anonymous SSE stream and dispatch upstream changes. */
async function openUpstreamStream(request: {
  url: string;
  headers: Record<string, string>;
  signal: AbortSignal;
  onUpstreamChange: () => void | Promise<void>;
  onCatchUp?: () => void | Promise<void>;
}): Promise<void> {
  const response = await fetch(request.url, {
    method: "GET",
    headers: {
      Accept: "text/event-stream",
      ...request.headers,
    },
    // Avoid Firefox (and intermediaries) caching/buffering the stream oddly.
    cache: "no-store",
    signal: request.signal,
  });

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new SubscribeHttpError(
      response.status,
      `subscribe failed: ${response.status}${body ? ` ${body}` : ""}`,
    );
  }
  if (!response.body) {
    throw new Error("subscribe failed: empty body");
  }

  // Catch up as soon as the stream is live (missed events while disconnected).
  if (request.onCatchUp) {
    await request.onCatchUp();
  }

  // Read bytes + decode manually. pipeThrough(TextDecoderStream) has been
  // flaky cross-origin in some Firefox builds; this path is more reliable.
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        break;
      }
      buffer += decoder.decode(value, { stream: true });

      let splitAt = buffer.indexOf("\n\n");
      while (splitAt >= 0) {
        const frame = buffer.slice(0, splitAt);
        buffer = buffer.slice(splitAt + 2);
        const eventName = parseSseEventName(frame);
        if (eventName === "upstreamChange") {
          // Do not await the handler.
          // If we wait for sync, this loop stops reading frames.
          // Later wake-ups then queue and each one starts another full sync.
          // Fire the handler and keep reading. The sync runner merges overlap.
          void request.onUpstreamChange();
        }
        splitAt = buffer.indexOf("\n\n");
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/** Exposed for tests. Returns the SSE `event:` field, defaulting to `message`. */
export function parseSseEventName(frame: string): string {
  let eventName = "message";
  for (const rawLine of frame.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    if (line.startsWith(":") || line === "") {
      continue;
    }
    if (line.startsWith("event:")) {
      eventName = line.slice("event:".length).trim();
    }
  }
  return eventName;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const id = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(id);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
