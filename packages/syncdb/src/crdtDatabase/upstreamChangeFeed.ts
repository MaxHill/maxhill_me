import { subscribeUrlFromBaseUrl } from "../sync/endpoints.ts";
import { MissingSyncCredentialsError, Sync } from "../sync/index.ts";

const DEFAULT_RECONNECT_DELAY_MS = 2_000;
const DEFAULT_CAPACITY_RETRY_DELAY_MS = 30_000;

type UpstreamChangeFeedDependencies = {
  syncManager: Sync;
  syncServerBaseUrl: string;
  dbName: string;
  clientId: string;
  onConnecting: () => void;
  onConnected: () => void;
  onDisconnected: (error: string) => void;
  onMissingCredentials: () => void;
  requestCatchupSync: (
    reason: "upstream-open" | "upstream-change" | "upstream-reconnect",
  ) => Promise<void>;
};

export class UpstreamChangeFeed {
  private abortController: AbortController | null = null;
  private runPromise: Promise<void> | null = null;

  constructor(private readonly dependencies: UpstreamChangeFeedDependencies) {}

  start(): void {
    if (this.abortController) {
      return;
    }
    this.abortController = new AbortController();
    this.runPromise = this.run(this.abortController.signal).finally(() => {
      this.runPromise = null;
      this.abortController = null;
    });
  }

  async stop(): Promise<void> {
    this.abortController?.abort();
    await this.runPromise;
  }

  private async run(signal: AbortSignal): Promise<void> {
    const url = subscribeUrlFromBaseUrl(
      this.dependencies.syncServerBaseUrl,
      this.dependencies.dbName,
      this.dependencies.clientId,
    );

    while (!signal.aborted) {
      this.dependencies.onConnecting();
      try {
        await this.openStream(url, signal);
      } catch (error) {
        if (signal.aborted) {
          return;
        }
        if (error instanceof MissingSyncCredentialsError) {
          this.dependencies.onMissingCredentials();
          await sleep(DEFAULT_RECONNECT_DELAY_MS, signal);
          continue;
        }

        const status = (error as { status?: number }).status;
        if (status === 401 || status === 403) {
          const shouldRetry = await this.dependencies.syncManager.retryUnauthorized();
          if (!shouldRetry || signal.aborted) {
            this.dependencies.onDisconnected(`unauthorized:${status}`);
            return;
          }
          continue;
        }

        if (status === 429) {
          this.dependencies.onDisconnected("capacity");
          await this.dependencies.requestCatchupSync("upstream-reconnect");
          await sleep(DEFAULT_CAPACITY_RETRY_DELAY_MS, signal);
          continue;
        }

        this.dependencies.onDisconnected(error instanceof Error ? error.message : String(error));
      }

      if (signal.aborted) {
        return;
      }
      await this.dependencies.requestCatchupSync("upstream-reconnect");
      await sleep(DEFAULT_RECONNECT_DELAY_MS, signal);
    }
  }

  private async openStream(url: string, signal: AbortSignal): Promise<void> {
    const providedHeaders = await this.dependencies.syncManager.buildRequestHeaders();
    if (providedHeaders === null) {
      throw new MissingSyncCredentialsError();
    }

    const response = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "text/event-stream",
        ...providedHeaders,
      },
      cache: "no-store",
      signal,
    });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new SubscribeHttpError(response.status, body || response.statusText);
    }
    if (!response.body) {
      throw new Error("upstream subscribe failed: empty body");
    }

    this.dependencies.onConnected();
    void this.dependencies.requestCatchupSync("upstream-open");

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
          if (isUpstreamWakeupFrame(frame)) {
            void this.dependencies.requestCatchupSync("upstream-change");
          }
          splitAt = buffer.indexOf("\n\n");
        }
      }
    } finally {
      reader.releaseLock();
    }
  }
}

class SubscribeHttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "SubscribeHttpError";
  }
}

export function isUpstreamWakeupFrame(frame: string): boolean {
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
  return eventName === "upstreamChange";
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
