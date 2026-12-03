import { assertValidDbName } from "../dbName.ts";
import { Sync } from "../sync/index.ts";
import type { SubscriptionCallbackHandler } from "../tableSubscriptions.ts";
import { UpstreamChangeFeed } from "./upstreamChangeFeed.ts";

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
  private upstreamFeed: UpstreamChangeFeed | null = null;

  private readonly schedule: { intervalMs: number; startupDelayMs: number } | false;
  private readonly localChanges: { debounceMs: number } | false;
  private readonly upstreamChanges: boolean;

  // Preserve the existing positional constructor API for callers.
  // eslint-disable-next-line max-params
  constructor(
    private readonly driver: SyncDriver,
    private readonly syncManager: Sync,
    private readonly syncServerBaseUrl: string,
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
      this.upstreamFeed = new UpstreamChangeFeed({
        syncManager: this.syncManager,
        syncServerBaseUrl: this.syncServerBaseUrl,
        dbName: this.dbName,
        clientId: this.driver.clientId,
        onConnecting: () => {
          this.emitEvent({ type: "upstream", status: "connecting" });
        },
        onConnected: () => {
          this.emitEvent({ type: "upstream", status: "connected" });
        },
        onDisconnected: (error) => {
          this.emitEvent({ type: "upstream", status: "disconnected", error });
        },
        onMissingCredentials: () => {
          this.emitEvent({
            type: "sync",
            status: "skipped",
            reason: "upstream-connect",
            pending: false,
            error: "missing-credentials",
          });
        },
        requestCatchupSync: (reason) => this.requestSync(reason),
      });
      this.upstreamFeed.start();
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

    const upstreamFeed = this.upstreamFeed;
    this.upstreamFeed = null;
    await upstreamFeed?.stop();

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

  private emitEvent(event: SyncSessionEvent): void {
    try {
      this.options.onEvent?.(event);
    } catch (error) {
      console.error("sync session onEvent callback failed", error);
    }
  }
}

