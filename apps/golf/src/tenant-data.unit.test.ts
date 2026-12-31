import { afterEach, expect, it, vi } from "vitest";
import { newDatabase } from "@maxhill/syncdb";
import { TenantData, type AppAuth, type Scope } from "../../shared/tenant-data";

const opened: Array<{ close(): Promise<void> }> = [];
let change: ((value: boolean) => void) | undefined;
// Retire each fixture's owners and restore globals so pending effects cannot leak between cases.
afterEach(async () => {
  change?.(false);
  await Promise.all(opened.splice(0).map((db) => db.close().catch(() => {})));
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// Keep transferable objects and excluded metadata in one real IndexedDB-backed test schema.
const schema = () => newDatabase("work").addTable("objects", {}).addTable("metadata", {});
type TestDatabase = ReturnType<ReturnType<typeof schema>["build"]>;
type Acknowledgement = { clientId: string; lastMutationID: number };

// Let each test release a real async boundary explicitly instead of depending on timer ordering.
function deferred<T>() {
  let resolve!: (value: T) => void;
  // Expose the resolver so held opens and uploads finish only when the test permits them.
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

// Exercise public data APIs with durable replicas and controllable open, sync and auth effects.
function fixture(options: {
  sync?: (database: TestDatabase, scope: Scope) => Promise<Acknowledgement>;
  opening?: Promise<void>; failGuest?: boolean; failTenant?: boolean;
} = {}) {
  let actor = "alice";
  const auth: AppAuth = {
    getStoredUserID: () => actor,
    getToken: async () => "test-token",
    // Capture the data owner's auth listener for synchronous account-change tests and teardown.
    onAuthChange: (callback) => {
      change = callback;
      // This fixture stores a single listener, so removing an external registration needs no work.
      return () => {};
    },
  };
  const prefix = crypto.randomUUID();
  const subscriptions: Array<{ scope: Scope; wake: () => void; denied: () => void }> = [];
  // Isolate persisted replicas and retain handles for cleanup even when opening is held.
  const open = async (name: string) => {
    const db = await schema().withLocalDatabaseName(`${prefix}:${name}`).build().open();
    opened.push(db);
    return db;
  };
  const data = new TenantData({
    auth,
    dbName: "work",
    eligible: ["objects"],
    // Fail once when requested so a second guest acquisition proves failed-entry eviction.
    guest: () => {
      if (options.failGuest) {
        options.failGuest = false;
        return Promise.reject(new Error("guest unavailable"));
      }
      return open("guest");
    },
    // Open a real tenant replica with optional delayed readiness or one injected open failure.
    build: async (name, scope) => {
      if (options.failTenant) {
        options.failTenant = false;
        throw new Error("tenant unavailable");
      }
      const db = await open(name);
      await options.opening;
      // Control network outcomes without bypassing the real owner's queue or local database writes.
      vi.spyOn(db, "sync").mockImplementation(async () => {
        if (options.sync) { return options.sync(db, scope); }
        if (!navigator.onLine) {
          throw new Error("offline");
        }
        return { clientId: db.clientId, lastMutationID: 0 };
      });
      return db;
    },
    // Expose upstream wake and denial callbacks so tests can interleave them with held uploads.
    subscribe: (_database, scope, wake, denied) => {
      const subscription = { scope, wake, denied };
      subscriptions.push(subscription);
      // No external connection exists; retained callbacks intentionally simulate late delivery.
      return () => {};
    },
  });
  return {
    data, subscriptions,
    // Update identity before notifying, matching the auth contract for retiring cached replicas.
    actor: (id: string) => {
      actor = id;
      change?.(true);
    },
  };
}

it("keeps local work separate and retries the original unconfirmed snapshot", async () => {
  const { data } = fixture();
  const guest = await data.getLocal();
  expect(await data.hasLocalWork()).toBe(false);
  await guest.table("metadata").set("owner", { secret: "not transferable" });
  await guest.table("objects").set("deleted", { title: "removed" });
  await guest.table("objects").delete("deleted");
  expect(await data.hasLocalWork()).toBe(false);
  await guest.table("objects").set("id-1", { title: "captured" });
  expect(await data.hasLocalWork()).toBe(true);
  const target = await data.get("team");
  expect(await target.snapshot(["objects"])).toEqual({ objects: [] });
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  await expect(data.addLocalWork("team")).rejects.toThrow("offline");
  const latest = await target.table("objects").set("id-1", { title: "newer tenant edit" });
  await guest.table("objects").set("later", { title: "saved after capture" });
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  vi.spyOn(target, "sync").mockResolvedValue({
    clientId: latest.clientId,
    lastMutationID: latest.mutationID,
  });
  expect(await data.addLocalWork("team")).toContain("uploaded");
  expect(await target.snapshot(["objects", "metadata"])).toEqual({
    objects: [{ _key: "id-1", title: "newer tenant edit" }],
    metadata: [],
  });
  expect((await guest.snapshot(["objects"])).objects).toHaveLength(2);
});

it("isolates accounts within a tenant and retains the original account replica", async () => {
  const { data, actor } = fixture();
  const alice = await data.get("team");
  const id = alice.clientId;
  await alice.table("objects").set("a", { owner: "alice" });
  actor("bob");
  const bob = await data.get("team");
  expect((await bob.snapshot(["objects"])).objects).toEqual([]);
  expect(bob.clientId).not.toBe(id);
  actor("alice");
  const returning = await data.get("team");
  expect(returning.clientId).toBe(id);
  expect(await returning.table("objects").get("a")).toEqual({ _key: "a", owner: "alice" });
});

// Failed opens must not poison future acquisitions, and concurrent reads must share a ready handle.
it("retries failed guest and tenant opens and shares each successful handle", async () => {
  const { data } = fixture({ failGuest: true, failTenant: true });
  await expect(data.getLocal()).rejects.toThrow("guest unavailable");
  const [guest, sameGuest] = await Promise.all([data.getLocal(), data.getLocal()]);
  expect(guest).toBe(sameGuest);
  await expect(data.get("team")).rejects.toThrow("tenant unavailable");
  const [tenant, sameTenant] = await Promise.all([data.get("team"), data.get("team")]);
  expect(tenant).toBe(sameTenant);
  expect(tenant).not.toBe(guest);
});

// An upload started before copying cannot confirm the transfer; intervening wake-ups share a rerun.
it("coalesces transfer and wake-ups behind an upload that began before the copy", async () => {
  const first = deferred<Acknowledgement>();
  const second = deferred<Acknowledgement>();
  const uploads: string[][] = [];
  // Record contents and hold both acknowledgements to distinguish old and covering uploads.
  const { data, subscriptions } = fixture({ sync: async (database) => {
    // Compare only object keys so the assertion identifies which snapshot each upload could cover.
    uploads.push((await database.snapshot(["objects"])).objects!.map((object) => object._key));
    return uploads.length === 1 ? first.promise : second.promise;
  } });
  const source = await data.getLocal();
  await source.table("objects").set("saved", { title: "local" });
  const target = await data.get("team");
  // Begin the transfer only after the initial run has read the still-empty destination.
  await vi.waitFor(() => expect(uploads).toEqual([[]]));
  let transferred = false;
  // Observe completion separately so the old acknowledgement cannot silently satisfy the transfer.
  const transfer = data.addLocalWork("team").then((message) => {
    transferred = true;
    return message;
  });
  // Deliver competing wake-ups only after the copy is visible locally, while the first run is held.
  await vi.waitFor(async () => expect(await target.table("objects").get("saved"))
    .toEqual({ _key: "saved", title: "local" }));
  window.dispatchEvent(new Event("online"));
  subscriptions[0]!.wake();
  expect(uploads).toHaveLength(1);
  first.resolve({ clientId: target.clientId, lastMutationID: 0 });
  // The trailing upload must include the copied key before its acknowledgement can confirm it.
  await vi.waitFor(() => expect(uploads).toEqual([[], ["saved"]]));
  expect(transferred).toBe(false);
  second.resolve({ clientId: target.clientId, lastMutationID: 1 });
  expect(await transfer).toContain("uploaded");
  expect(uploads).toHaveLength(2);
  expect(await source.table("objects").get("saved")).toEqual({ _key: "saved", title: "local" });
});

// Tenant a's failure and recovery must neither overwrite tenant b nor notify a disposed view.
it("keeps failures scoped and clears only the recovering scope's sync error", async () => {
  let offline = true;
  // Fail one selected scope only, leaving a second scope as an independent successful control.
  const { data } = fixture({ sync: async (database, scope) => {
    if (scope.tenantId === "a" && offline) { throw new Error("a offline"); }
    return { clientId: database.clientId, lastMutationID: 0 };
  } });
  const a = { userId: "alice", tenantId: "a" };
  const b = { userId: "alice", tenantId: "b" };
  expect(await data.requestSync("a")).toEqual({ kind: "retryableFailure", message: "a offline" });
  expect((await data.requestSync("b")).kind).toBe("success");
  expect(data.syncHealth(a)?.outcome).toEqual({ kind: "retryableFailure", message: "a offline" });
  expect(data.syncHealth(b)?.outcome?.kind).toBe("success");
  const notices: unknown[] = [];
  // Count observable deliveries to ensure unsubscribing prevents later recovery notifications.
  const stop = data.observeSync(a, (health) => notices.push(health));
  stop();
  const count = notices.length;
  offline = false;
  expect((await data.requestSync("a")).kind).toBe("success");
  expect(data.syncHealth(a)?.outcome?.kind).toBe("success");
  expect(notices).toHaveLength(count);
});

// Membership may recover denied sync, but must not overlap an old run or publish its stale receipt.
it("keeps denied replicas local and drains an old run before verified resume", async () => {
  const held = deferred<Acknowledgement>();
  let uploads = 0;
  // Hold the denied run and give the resumed run a distinct watermark to detect stale completion.
  const { data, subscriptions } = fixture({ sync: async (database) => {
    uploads++;
    if (uploads === 1) { return held.promise; }
    return { clientId: database.clientId, lastMutationID: 0 };
  } });
  const scope = { userId: "alice", tenantId: "team" };
  const target = await data.get("team");
  const pending = data.requestSync("team");
  // Wait for the caller to queue behind the held run before simulating subscription denial.
  await vi.waitFor(() => expect(data.syncHealth(scope)?.state)
    .toEqual({ kind: "running", rerun: true }));
  const beforeDenial = data.syncHealth(scope);
  const oldSubscription = subscriptions[0]!;
  oldSubscription.denied();
  expect((await pending).kind).toBe("blocked");
  const denied = data.syncHealth(scope);
  expect(await data.get("team")).toBe(target);
  data.resumeSync(scope, beforeDenial);
  expect(data.syncHealth(scope)).toBe(denied);
  data.resumeSync(scope, denied);
  oldSubscription.wake();
  window.dispatchEvent(new Event("online"));
  expect(uploads).toBe(1);
  expect(data.syncHealth(scope)?.state.kind).toBe("quiescing");
  held.resolve({ clientId: target.clientId, lastMutationID: 123 });
  // Observe recovery through public health, not private scheduler callbacks or promise ordering.
  await vi.waitFor(() => expect(data.syncHealth(scope)?.outcome?.kind).toBe("success"));
  expect(uploads).toBe(2);
  expect(data.syncHealth(scope)?.outcome).toEqual({ kind: "success",
    acknowledgement: { clientId: target.clientId, lastMutationID: 0 } });
  await target.table("objects").set("retained", { title: "still local" });
  expect(await target.table("objects").get("retained"))
    .toEqual({ _key: "retained", title: "still local" });
});

// Reacquiring cached data or coming online must not bypass denial or resurrect a retired endpoint.
it("keeps terminal errors blocked on acquisition and respects endpoint retirement", async () => {
  for (const name of ["TENANT_ACCESS_DENIED", "SYNC_ENDPOINT_RETIRED"]) {
    // Return each existing terminal error through the same transport path used by ordinary sync.
    const { data } = fixture({ sync: async () => {
      throw Object.assign(new Error(name), { name });
    } });
    const scope = { userId: "alice", tenantId: "team" };
    const target = await data.get("team");
    // Ensure terminal classification has finished before probing automatic restart sources.
    await vi.waitFor(() => expect(data.syncHealth(scope)?.state.kind).toBe("blocked"));
    const blocked = data.syncHealth(scope);
    expect(await data.get("team")).toBe(target);
    window.dispatchEvent(new Event("online"));
    expect(data.syncHealth(scope)).toBe(blocked);
    expect((await data.requestSync("team")).kind).toBe("blocked");
    if (name === "SYNC_ENDPOINT_RETIRED") {
      data.resumeSync(scope, blocked);
      expect(data.syncHealth(scope)).toBe(blocked);
    }
    change?.(false);
  }
});

// Late opens and identity reads must fail instead of attaching old-account effects to the cache.
it("closes stale opens without attaching a runner and ignores stale identity reads", async () => {
  const opening = deferred<void>();
  const { data, actor, subscriptions } = fixture({ opening: opening.promise });
  const stale = expect(data.get("team")).rejects.toThrow("Account changed");
  // Switch accounts after a handle exists but before its opening continuation may activate sync.
  await vi.waitFor(() => expect(opened).toHaveLength(1));
  actor("bob");
  opening.resolve();
  await stale;
  expect(subscriptions).toHaveLength(0);
  const bob = await data.get("team");
  expect((await bob.snapshot(["objects"])).objects).toEqual([]);
  // Read attached scopes to distinguish a fresh Bob owner from any mistakenly retained Alice owner.
  expect(subscriptions.map((subscription) => subscription.scope.userId)).toEqual(["bob"]);
  const oldRead = expect(data.get("other")).rejects.toThrow("Account changed");
  actor("carol");
  await oldRead;
  expect(data.syncHealth({ userId: "bob", tenantId: "other" })).toBeUndefined();
});

// Logout must release a pending transfer without recording a late old-account upload as confirmed.
it("settles transfers on account change without confirming from a late upload", async () => {
  const held = deferred<Acknowledgement>();
  // Leave transport unresolved until after the account changes, exposing stale confirmation bugs.
  const { data, actor } = fixture({ sync: () => held.promise });
  const source = await data.getLocal();
  await source.table("objects").set("saved", { title: "captured" });
  const target = await data.get("team");
  const transfer = expect(data.addLocalWork("team")).rejects.toThrow("Account changed");
  // Retire after copying but before acknowledgement, rather than merely rejecting input.
  await vi.waitFor(async () => expect(await target.table("objects").get("saved"))
    .toEqual({ _key: "saved", title: "captured" }));
  actor("bob");
  await transfer;
  held.resolve({ clientId: target.clientId, lastMutationID: 100 });
  await Promise.resolve();
  // Inspect the persisted retry marker to prove the guest copy still needs upload confirmation.
  const attempt = await source.write((tx) =>
    tx.local.get<{ confirmed: boolean }>("attempt:alice:team:work"));
  expect(attempt?.confirmed).toBe(false);
  expect(data.syncHealth({ userId: "alice", tenantId: "team" })).toBeUndefined();
});
