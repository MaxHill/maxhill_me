import type { Sync } from "../sync/index.ts";
import { TableSubscriptions } from "../tableSubscriptions.ts";
import { SyncRunner } from "./syncRunner.ts";
import { runUpstreamSubscription, subscribeUrlFromSyncUrl } from "./upstreamSubscription.ts";

type Acknowledgement = { clientId: string; lastMutationID: number };
type Worker = {
  exchange: (transport: Sync) => Promise<Acknowledgement>;
  close: () => Promise<void>;
};
type ReplicaScope = {
  localName: string; remote: string; tenantId: string; dbName: string; clientId: string;
};
export type SyncMember = {
  transport: Sync;
  changed: () => void;
  worker: () => Worker;
  headers?: () => Promise<Record<string, string>>;
  onUnauthorized?: () => Promise<boolean>;
  upstreamChanges?: boolean;
};
const replicas = new Map<string, ReplicaSync>();

/** Share scheduling in this tab, with storage owned independently of every caller handle. */
export function joinReplica(
  scope: ReplicaScope, member: SyncMember,
): ReplicaSync {
  const { localName, remote, tenantId, dbName } = scope;
  const identity = JSON.stringify([localName, remote, tenantId, dbName]);
  let replica = replicas.get(identity);
  if (!replica) {
    replica = new ReplicaSync(identity, scope);
    replicas.set(identity, replica);
  }
  replica.members.add(member);
  return replica;
}

/** One background leader and one exchange queue per persisted replica, not per UI connection. */
export class ReplicaSync {
  readonly members = new Set<SyncMember>();
  private readonly leases = new Set<object>();
  private worker: Worker | undefined;
  private readonly abort = new AbortController();
  readonly runner: SyncRunner;

  /** Install the scheduler without opening a worker connection or starting background work. */
  constructor(private readonly identity: string, private readonly scope: ReplicaScope) {
    this.runner = new SyncRunner({
      sync: () => this.exchange(),
      connect: (wake, denied) => this.connect(wake, denied),
      // Project one health snapshot onto every live caller's storage status.
      changed: () => { for (const member of this.members) { member.changed(); } },
    });
  }

  /** Keep automatic work alive until the last independent lease is released. */
  keepSynced(): () => void {
    const lease = {};
    this.leases.add(lease);
    const { kind } = this.runner.health.state;
    if (this.leases.size === 1 && (kind === "idle" || kind === "running")) {
      this.runner.start();
    }
    // Idempotent release stops wake-ups only; explicit flushes retain their queue and storage.
    return () => {
      this.leases.delete(lease);
      if (!this.leases.size) { this.runner.disconnect(); }
    };
  }

  /** Close the worker only when no account-owned handle can still request an exchange. */
  leave(member: SyncMember): void {
    this.members.delete(member);
    if (this.members.size) { return; }
    replicas.delete(this.identity);
    this.abort.abort();
    this.runner.stop();
    void this.worker?.close();
  }

  /** Choose credentials from a live member rather than retaining the first caller's account. */
  private member(): SyncMember {
    this.abort.signal.throwIfAborted();
    return [...this.members].at(-1)!;
  }

  /** Hold the browser lock across reading the request, the network, and applying its response. */
  private async exchange(): Promise<Acknowledgement> {
    const run = async () => {
      this.abort.signal.throwIfAborted();
      this.worker ??= this.member().worker();
      const member = this.member();
      try { return await this.worker.exchange(member.transport); }
      catch (error) {
        if (error instanceof Error &&
            (error.name === "TENANT_ACCESS_DENIED" || error.name === "SYNC_ENDPOINT_RETIRED")) {
          throw error;
        }
        // A closing caller may invalidate credentials while another caller is still waiting.
        if (!this.members.has(member) && this.members.size) {
          return this.worker.exchange(this.member().transport);
        }
        throw error;
      }
    };
    // Older browsers retain in-tab serialization and protocol validation, without tab exclusivity.
    return globalThis.navigator?.locks
      ? navigator.locks.request(`syncdb:${this.scope.localName}:exchange`,
        { signal: this.abort.signal }, run)
      : run();
  }

  /** Elect one tab for polling, local wake-ups, online hints and the optional upstream stream. */
  private connect(wake: () => void, denied: () => void): (() => void) | undefined {
    if (!this.leases.size) { return undefined; }
    const { localName, remote, tenantId, dbName, clientId } = this.scope;
    const abort = new AbortController();
    let cleanup: (() => void) | undefined;
    // A waiting tab catches up after leadership changes, including writes missed while waiting.
    const lead = async () => {
      if (abort.signal.aborted) { return; }
      const subscriptions = new TableSubscriptions(localName);
      subscriptions.open();
      subscriptions.subscribeDatabase(wake, "local");
      const timer = setInterval(wake, 60_000);
      globalThis.addEventListener?.("online", wake);
      cleanup = () => {
        subscriptions.close(); clearInterval(timer);
        globalThis.removeEventListener?.("online", wake);
      };
      wake();
      if (this.member().upstreamChanges && !abort.signal.aborted) {
        const url = new URL(subscribeUrlFromSyncUrl(remote, dbName, clientId));
        url.searchParams.set("tenantId", tenantId);
        void runUpstreamSubscription({
          url: url.toString(), signal: abort.signal,
          // Retry provider selection if its account-owned handle closes during token acquisition.
          getHeaders: async () => {
            const member = this.member();
            let headers: Record<string, string>;
            try { headers = await member.headers?.() ?? {}; }
            catch (error) {
              if (this.members.has(member)) { throw error; }
              headers = await this.member().headers?.() ?? {};
            }
            abort.signal.throwIfAborted();
            return this.members.has(member) ? headers : await this.member().headers?.() ?? {};
          },
          onUnauthorized: async () => await this.member().onUnauthorized?.() ?? false,
          onUpstreamChange: wake, onCatchUp: wake, onDenied: denied,
        }).catch((error) => { if (!abort.signal.aborted) { console.warn(error); } });
      }
      await new Promise<void>((resolve) => {
        if (abort.signal.aborted) { resolve(); return; }
        abort.signal.addEventListener("abort", () => resolve(), { once: true });
      });
    };
    const starting = globalThis.navigator?.locks
      ? navigator.locks.request(`syncdb:${localName}:background`, { signal: abort.signal }, lead)
      : lead();
    // Treat setup failure identically with and without browser locks, releasing partial effects.
    void starting.catch((error) => {
      cleanup?.();
      if (!abort.signal.aborted) { console.warn(error); }
      abort.abort();
    });
    // Release both active leadership and a queued request without touching explicit uploads.
    return () => { abort.abort(); cleanup?.(); };
  }
}
