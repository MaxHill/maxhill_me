import { assertValidDbName } from "../dbName.ts";
import { MissingSyncCredentialsError, Sync } from "../sync/index.ts";
import type { SubscriptionCallbackHandler } from "../tableSubscriptions.ts";

export type SyncSessionEvent =
  | {
      type: "sync";
      status: "in-flight" | "ok" | "failed" | "skipped";
      reason: string;
      pending: boolean;
      error?: string;
    }
  | { type: "upstream"; status: "connecting" | "connected" | "disconnected"; error?: string };

export type SyncSessionOptions = {
  schedule?: { intervalMs?: number; startupDelayMs?: number } | false;
  localChanges?: { debounceMs?: number } | false;
  upstreamChanges?: boolean;
  onEvent?: (event: SyncSessionEvent) => void;
};

const DEFAULT_SCHEDULE_INTERVAL_MS = 120_000;
const DEFAULT_STARTUP_DELAY_MS = 500;
const DEFAULT_LOCAL_CHANGE_DEBOUNCE_MS = 1_000;

export type SyncSessionHandle = {
  requestSync: (reason?: string) => Promise<void>;
  stop: () => Promise<void>;
};

type SyncDriver = {
  sync: () => Promise<"ok" | "skipped">;
  subscribe: (handler: SubscriptionCallbackHandler, source: "local") => () => void;
  clientId: string;
};
export class SyncSession {
  private syncInFlight = false;
  private syncAgain = false;
  private pendingReason: string | null = null;
  private inFlightPromise: Promise<void> | null = null;
  private stopped = false;

  private localDebounceId: ReturnType<typeof setTimeout> | null = null;
  private scheduleStartupId: ReturnType<typeof setTimeout> | null = null;
  private scheduleIntervalId: ReturnType<typeof setInterval> | null = null;
  private unsubscribeLocal: (() => void) | null = null;
  private upstreamAbort: AbortController | null = null;

  // Preserve the existing positional constructor API for callers.
  // eslint-disable-next-line max-params
  private readonly schedule: { intervalMs: number; startupDelayMs: number } | false;
  private readonly localChanges: { debounceMs: number } | false;
  private readonly upstreamChanges: boolean;

  constructor(
    private readonly driver: SyncDriver,
    private readonly syncManager: Sync,
    private readonly syncRemote: string,
    private readonly dbName: string,
    private readonly options: SyncSessionOptions = {},
  ) {
    assertValidDbName(dbName);
    this.schedule = options.schedule === false
      ? false
      : {
        intervalMs: options.schedule?.intervalMs ?? DEFAULT_SCHEDULE_INTERVAL_MS,
        startupDelayMs: options.schedule?.startupDelayMs ?? DEFAULT_STARTUP_DELAY_MS,
      };
    this.localChanges = options.localChanges === false
      ? false
      : { debounceMs: options.localChanges?.debounceMs ?? DEFAULT_LOCAL_CHANGE_DEBOUNCE_MS };
    this.upstreamChanges = options.upstreamChanges ?? true;
  }

  start(): void {
    this.requestSync("startup").catch(() => undefined);

    if (this.schedule) {
      this.scheduleStartupId = setTimeout(() => {
        void this.requestSync("schedule-startup");
      }, this.schedule.startupDelayMs);

      this.scheduleIntervalId = setInterval(() => {
        void this.requestSync("schedule");
      }, this.schedule.intervalMs);
    }

    const localChanges = this.localChanges;
    if (localChanges) {
      this.unsubscribeLocal = this.driver.subscribe(() => {
        if (this.localDebounceId) {
          clearTimeout(this.localDebounceId);
        }
        this.localDebounceId = setTimeout(() => {
          this.localDebounceId = null;
          void this.requestSync("local-change");
        }, localChanges.debounceMs);
      }, "local");
    }

    if (this.upstreamChanges) {
      this.upstreamAbort = new AbortController();
      void this.runUpstreamLoop(this.upstreamAbort.signal);
    }
  }

  async requestSync(reason = "manual"): Promise<void> {
    if (this.stopped) {
      return;
    }
    if (this.syncInFlight) {
      this.syncAgain = true;
      this.pendingReason = reason;
      this.emitEvent({ type: "sync", status: "in-flight", reason, pending: true });
      return this.inFlightPromise ?? Promise.resolve();
    }

    this.syncInFlight = true;
    const run = this.runSyncLoop(reason).finally(() => {
      this.syncInFlight = false;
      this.inFlightPromise = null;
    });
    this.inFlightPromise = run;
    return run;
  }

  async stop(): Promise<void> {
    if (this.stopped) {
      await this.inFlightPromise;
      return;
    }

    this.stopped = true;
    this.syncAgain = false;
    this.pendingReason = null;

    if (this.localDebounceId) {
      clearTimeout(this.localDebounceId);
      this.localDebounceId = null;
    }
    if (this.scheduleStartupId) {
      clearTimeout(this.scheduleStartupId);
      this.scheduleStartupId = null;
    }
    if (this.scheduleIntervalId) {
      clearInterval(this.scheduleIntervalId);
      this.scheduleIntervalId = null;
    }

    this.unsubscribeLocal?.();
    this.unsubscribeLocal = null;

    this.upstreamAbort?.abort();
    this.upstreamAbort = null;

    await this.inFlightPromise;
  }

  private async runSyncLoop(initialReason: string): Promise<void> {
    let reason: string | null = initialReason;
    while (reason && !this.stopped) {
      const currentReason: string = reason;
      this.emitEvent({
        type: "sync",
        status: "in-flight",
        reason: currentReason,
        pending: this.syncAgain,
      });

      try {
        const result = await this.driver.sync();
        if (this.stopped) {
          return;
        }
        this.emitEvent({
          type: "sync",
          status: result,
          reason: currentReason,
          pending: this.syncAgain,
          ...(result === "skipped" ? { error: "missing-credentials" } : {}),
        });
      } catch (error) {
        if (this.stopped) {
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        this.emitEvent({
          type: "sync",
          status: "failed",
          reason: currentReason,
          pending: this.syncAgain,
          error: message,
        });
      }

      if (!this.syncAgain) {
        reason = null;
        continue;
      }
      reason = this.pendingReason ?? `${currentReason}-retry`;
      this.syncAgain = false;
      this.pendingReason = null;
    }
  }

  private async runUpstreamLoop(signal: AbortSignal): Promise<void> {
    const reconnectDelayMs = 2_000;
    const capacityRetryDelayMs = 30_000;
    const url = subscribeUrlFromSyncUrl(this.syncRemote, this.dbName, this.driver.clientId);

    while (!signal.aborted) {
      this.emitEvent({ type: "upstream", status: "connecting" });
      try {
        await this.openUpstreamStream(url, signal);
      } catch (error) {
        if (signal.aborted) {
          return;
        }
        if (error instanceof MissingSyncCredentialsError) {
          this.emitEvent({
            type: "sync",
            status: "skipped",
            reason: "upstream-connect",
            pending: false,
            error: "missing-credentials",
          });
          await sleep(reconnectDelayMs, signal);
          continue;
        }
        const status = (error as { status?: number }).status;
        if (status === 401 || status === 403) {
          const shouldRetry = await this.syncManager.retryUnauthorized();
          if (!shouldRetry || signal.aborted) {
            this.emitEvent({
              type: "upstream",
              status: "disconnected",
              error: `unauthorized:${status}`,
            });
            return;
          }
          continue;
        }
        if (status === 429) {
          this.emitEvent({ type: "upstream", status: "disconnected", error: "capacity" });
          await this.requestSync("upstream-reconnect");
          await sleep(capacityRetryDelayMs, signal);
          continue;
        }

        this.emitEvent({
          type: "upstream",
          status: "disconnected",
          error: error instanceof Error ? error.message : String(error),
        });
      }

      if (signal.aborted) {
        return;
      }
      await this.requestSync("upstream-reconnect");
      await sleep(reconnectDelayMs, signal);
    }
  }

  private async openUpstreamStream(url: string, signal: AbortSignal): Promise<void> {
    const providedHeaders = await this.syncManager.buildRequestHeaders();
    if (providedHeaders === null) {
      throw new MissingSyncCredentialsError();
    }

    const headers: Record<string, string> = {
      Accept: "text/event-stream",
      ...providedHeaders,
    };

    const response = await fetch(url, {
      method: "GET",
      headers,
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

    this.emitEvent({ type: "upstream", status: "connected" });
    void this.requestSync("upstream-open");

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
            void this.requestSync("upstream-change");
          }
          splitAt = buffer.indexOf("\n\n");
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  private emitEvent(event: SyncSessionEvent): void {
    try {
      this.options.onEvent?.(event);
    } catch (error) {
      console.error("sync session onEvent callback failed", error);
    }
  }
}

class SubscribeHttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "SubscribeHttpError";
  }
}

export function subscribeUrlFromSyncUrl(syncUrl: string, dbName: string, clientId: string): string {
  const base = syncUrl.replace(/\/(?:v\d+\/)?sync\/?$/, "");
  const url = new URL(`${base}/subscribe/${encodeURIComponent(dbName)}`);
  url.searchParams.set("clientId", clientId);
  return url.toString();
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
