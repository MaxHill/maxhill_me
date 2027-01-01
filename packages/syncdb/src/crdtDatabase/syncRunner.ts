type Acknowledgement = { clientId: string; lastMutationID: number };
type BlockReason = "accessDenied" | "endpointRetired";
type Blocked = { kind: "blocked"; reason: BlockReason; message: string };
export type SyncOutcome =
  | { kind: "success"; acknowledgement: Acknowledgement }
  | { kind: "retryableFailure"; message: string; error: unknown }
  | Blocked
  | { kind: "stopped" };
export type SyncState =
  | { kind: "idle" }
  | { kind: "running"; rerun: boolean }
  | { kind: "quiescing"; block: Blocked; resume: boolean }
  | Blocked
  | { kind: "stopped" };
export type SyncHealth = { state: SyncState; outcome: SyncOutcome | null };
type Waiter = (outcome: SyncOutcome) => void;

/** One replica's serialized exchanges, independent of its background wake-up demand. */
export class SyncRunner {
  health: SyncHealth = { state: { kind: "idle" }, outcome: null };
  private flight: Promise<void> | undefined;
  private cleanup: (() => void) | undefined;
  private revision = 0;
  private effectsRevision = 0;
  private queued: Waiter[] = [];
  private active: Waiter[] = [];

  /** Inject replica effects to control scheduling without owning storage or transport. */
  constructor(private readonly options: {
    sync: () => Promise<Acknowledgement>;
    connect: (wake: () => void, denied: () => void) => (() => void) | undefined;
    changed: () => void;
  }) {}

  /** Attach one generation of wake-ups and start catch-up; discard callbacks from older effects. */
  start(): void {
    if (this.cleanup) { return; }
    const revision = ++this.effectsRevision;
    if (this.health.state.kind === "stopped") { return; }
    const cleanup = this.options.connect(
      // Ignore a detached subscription's late wake-up so it cannot restart blocked sync.
      () => { if (revision === this.effectsRevision) { this.wake(); } },
      // Stop this generation on confirmed exclusion while retaining the open local replica.
      () => {
        if (revision === this.effectsRevision) {
          this.block({ kind: "blocked", reason: "accessDenied",
            message: "Tenant access denied; local data is retained" });
        }
      },
    );
    if (revision === this.effectsRevision) {
      this.cleanup = cleanup;
    } else {
      cleanup?.();
    }
  }

  /** Await a later run so an older upload cannot confirm newly copied work. */
  request(): Promise<SyncOutcome> {
    const { state } = this.health;
    if (state.kind === "quiescing") {
      return Promise.resolve(state.block);
    }
    if (state.kind === "blocked" || state.kind === "stopped") {
      return Promise.resolve(state);
    }
    // Queue this caller separately from callers already awaiting the active upload.
    return new Promise((resolve) => {
      this.queued.push(resolve);
      this.wake();
    });
  }

  /** Resume verified access only after an old run drains; endpoint retirement stays terminal. */
  resume(): void {
    const { state } = this.health;
    if (state.kind === "quiescing" && state.block.reason === "accessDenied") {
      this.publish({ ...state, resume: true });
    } else if (state.kind === "blocked" && state.reason === "accessDenied") {
      this.publish({ kind: "idle" });
      this.start();
    }
  }

  /** Detach effects and release callers immediately; invalidate the uncancellable run's result. */
  stop(): void {
    this.revision++;
    this.disconnect();
    this.settle({ kind: "stopped" });
    this.publish({ kind: "stopped" });
  }

  /** Release background wake-ups without cancelling an exchange or its explicit waiters. */
  disconnect(): void {
    this.effectsRevision++;
    this.cleanup?.();
    this.cleanup = undefined;
  }

  /** Replace the health snapshot before notifying observers so every reader sees the same state. */
  private publish(state: SyncState, outcome = this.health.outcome): void {
    this.health = { state, outcome };
    this.options.changed();
  }

  /** Release active and queued callers when blocking or stopping prevents their uploads. */
  private settle(outcome: SyncOutcome): void {
    for (const waiter of [...this.active, ...this.queued]) {
      waiter(outcome);
    }
    this.active = [];
    this.queued = [];
  }

  /** Detach denied effects and retain the in-flight barrier to prevent concurrent resume. */
  block(block: Blocked): void {
    this.revision++;
    this.disconnect();
    this.settle(block);
    this.publish(this.flight ? { kind: "quiescing", block, resume: false } : block, block);
  }

  /** Start one upload or remember one trailing run, coalescing this replica's wake-ups. */
  private wake(): void {
    const { state } = this.health;
    if (state.kind !== "idle" && state.kind !== "running") {
      return;
    }
    if (this.flight) {
      this.publish({ kind: "running", rerun: true });
      return;
    }
    const revision = this.revision;
    this.active = this.queued.splice(0);
    // Install the barrier before publishing or calling external code.
    // Delay transport entry until the barrier exists, then suppress work invalidated in that gap.
    this.flight = Promise.resolve().then(async (): Promise<SyncOutcome> => {
      if (revision !== this.revision) { return { kind: "stopped" }; }
      try {
        return { kind: "success", acknowledgement: await this.options.sync() };
      } catch (error) {
        return this.failure(error);
      }
    })
      // Check every completion's generation before exposing its acknowledgement.
      .then((outcome) => this.complete(revision, outcome));
    this.publish({ kind: "running", rerun: false });
  }

  /** Translate existing transport errors into recoverable failures or explicit terminal blocks. */
  private failure(error: unknown): SyncOutcome {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof Error && error.name === "TENANT_ACCESS_DENIED") {
      return { kind: "blocked", reason: "accessDenied", message };
    }
    if (error instanceof Error && error.name === "SYNC_ENDPOINT_RETIRED") {
      return { kind: "blocked", reason: "endpointRetired", message };
    }
    return { kind: "retryableFailure", message, error };
  }

  /** Ignore stale results, drain verified resumes, and settle callers covered by this run. */
  private complete(revision: number, outcome: SyncOutcome): void {
    this.flight = undefined;
    const { state } = this.health;
    if (revision !== this.revision) {
      if (state.kind === "quiescing") {
        if (state.resume) { this.publish({ kind: "idle" }); this.start(); }
        else { this.publish(state.block); }
      }
      return;
    }
    if (outcome.kind === "blocked") {
      this.block(outcome);
      return;
    }
    const again = state.kind === "running" && state.rerun;
    for (const waiter of this.active) { waiter(outcome); }
    this.active = [];
    if (again) {
      this.health = { state: { kind: "idle" }, outcome };
      this.wake();
    } else {
      this.publish({ kind: "idle" }, outcome);
    }
  }
}
