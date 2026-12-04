import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  __getLifecycleSnapshotForTests,
  __resetApplicationLifecycleForTests,
  bootstrapApplicationLifecycle,
  get_DB,
  requestLifecycleSync,
} from "./application-lifecycle";
import { authClient, type UserSubjects } from "./features/auth/auth-client";

let authenticated = false;
let userID: string | null = null;
let authListener: ((state: boolean) => void) | undefined;

// Keep lifecycle transitions together so shared setup and teardown are visible.
// oxlint-disable-next-line max-lines-per-function
describe("database lifecycle actor", () => {
  beforeEach(() => {
    authenticated = false;
    userID = null;
    authListener = undefined;

    (
      authClient as unknown as {
        onAuthChange: (cb: (authenticated: boolean) => void) => () => void;
      }
    ).onAuthChange = (cb) => {
      authListener = cb;
      return () => {
        if (authListener === cb) {
          authListener = undefined;
        }
      };
    };

    (
      authClient as unknown as {
        getToken: () => Promise<string | null>;
      }
    ).getToken = async () => (authenticated ? "token" : null);

    (
      authClient as unknown as {
        getUserSubjects: () => Promise<UserSubjects | null>;
      }
    ).getUserSubjects = async () => (userID ? { userID } : null);
  });

  afterEach(async () => {
    await __resetApplicationLifecycleForTests();
    await deleteDatabase("golf-v3");
  });

  it("bootstraps auth and opens sync lifecycle for authenticated startup", async () => {
    authenticated = true;
    userID = "user-a";

    await get_DB();

    const snapshot = __getLifecycleSnapshotForTests();
    expect(snapshot.auth.status).to.equal("authenticated");
    expect(snapshot.auth.userID).to.equal("user-a");
    expect(snapshot.hasDb).to.equal(true);
    expect(snapshot.db.status).to.equal("ready");
    expect(snapshot.sync.running).to.equal(true);
    expect(window.__appDBSyncSession).to.not.equal(undefined);
  });

  it("tracks sync in-flight, coalesced requests, and failures", async () => {
    authenticated = true;
    userID = "user-a";

    bootstrapApplicationLifecycle();
    const db = await get_DB();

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

    const first = requestLifecycleSync("manual-1");
    const second = requestLifecycleSync("manual-2");
    release();
    await Promise.all([first, second]);

    let snapshot = __getLifecycleSnapshotForTests();
    expect(syncCalls).to.be.greaterThan(0);
    expect(snapshot.sync.status).to.equal("ok");
    expect(snapshot.sync.inFlight).to.equal(false);

    (db as any).syncInternal = async () => {
      throw new Error("boom");
    };

    await requestLifecycleSync("manual-fail");
    snapshot = __getLifecycleSnapshotForTests();
    expect(snapshot.sync.status).to.equal("failed");
    expect(snapshot.sync.reason).to.equal("manual-fail");
    expect(snapshot.sync.error).to.equal("boom");
  });

  it("tears down DB + sync on logout auth transition", async () => {
    authenticated = true;
    userID = "user-a";

    bootstrapApplicationLifecycle();
    await get_DB();

    authenticated = false;
    userID = null;
    authListener?.(false);
    await flush();

    const snapshot = __getLifecycleSnapshotForTests();
    expect(snapshot.auth.status).to.equal("guest");
    expect(snapshot.hasDb).to.equal(false);
    expect(["closing", "idle"]).to.include(snapshot.db.status);
    expect(snapshot.sync.running).to.equal(false);
    expect(window.__appDB).to.equal(undefined);
    expect(window.__appDBSyncSession).to.equal(undefined);
  });

  it("cancels lifecycle sync result on logout while sync is in-flight", async () => {
    authenticated = true;
    userID = "user-a";

    bootstrapApplicationLifecycle();
    const db = await get_DB();

    let releaseSync!: () => void;
    const syncGate = new Promise<void>((resolve) => {
      releaseSync = resolve;
    });

    let closeCalled = false;
    const originalClose = db.close.bind(db);
    (db as any).syncInternal = async () => {
      await syncGate;
      return "ok";
    };
    db.close = (async () => {
      closeCalled = true;
      await originalClose();
    }) as typeof db.close;

    const syncRequest = requestLifecycleSync("manual-logout-race");
    await flush();

    authenticated = false;
    userID = null;
    authListener?.(false);
    await flush();

    let snapshot = __getLifecycleSnapshotForTests();
    expect(snapshot.auth.status).to.equal("guest");
    expect(snapshot.hasDb).to.equal(false);
    expect(snapshot.sync.status).to.equal("idle");
    expect(closeCalled).to.equal(false);

    releaseSync();
    await syncRequest;
    await flush();

    snapshot = __getLifecycleSnapshotForTests();
    expect(closeCalled).to.equal(true);
    expect(snapshot.sync.status).to.equal("idle");
    expect(snapshot.sync.reason).to.equal(null);
    expect(snapshot.hasDb).to.equal(false);
  });

  it("resets local DB ownership when authenticated identity changes", async () => {
    authenticated = true;
    userID = "user-a";

    bootstrapApplicationLifecycle();
    const db = await get_DB();
    await db.table("shot_types").setRow("seed", { name: "Putt" });

    userID = "user-b";
    authListener?.(true);
    await flush();

    const switched = await get_DB();
    const shotType = await switched.table("shot_types").get("seed");
    const owner = await switched.table("user_settings").get("db_owner_user_id");
    const snapshot = __getLifecycleSnapshotForTests();

    expect(shotType).to.equal(undefined);
    expect(owner?.value).to.equal("user-b");
    expect(snapshot.auth.userID).to.equal("user-b");
    expect(snapshot.db.status).to.equal("ready");
    expect(snapshot.sync.running).to.equal(true);
  });

  it("keeps lifecycle stable across auth + db + sync transitions", async () => {
    authenticated = true;
    userID = "user-a";

    bootstrapApplicationLifecycle();
    const firstDb = await get_DB();
    (firstDb as any).syncInternal = async () => "ok";
    await requestLifecycleSync("transition-authenticated");

    let snapshot = __getLifecycleSnapshotForTests();
    expect(snapshot.auth.status).to.equal("authenticated");
    expect(snapshot.db.status).to.equal("ready");
    expect(snapshot.sync.status).to.equal("ok");

    authenticated = false;
    userID = null;
    authListener?.(false);
    await flush();

    snapshot = __getLifecycleSnapshotForTests();
    expect(snapshot.auth.status).to.equal("guest");
    expect(snapshot.hasDb).to.equal(false);
    expect(snapshot.sync.running).to.equal(false);

    authenticated = true;
    userID = "user-c";
    authListener?.(true);
    await flush();

    const secondDb = await get_DB();
    (secondDb as any).syncInternal = async () => "ok";
    await requestLifecycleSync("transition-reauthenticated");

    snapshot = __getLifecycleSnapshotForTests();
    expect(snapshot.auth.status).to.equal("authenticated");
    expect(snapshot.auth.userID).to.equal("user-c");
    expect(snapshot.db.status).to.equal("ready");
    expect(snapshot.sync.running).to.equal(true);
    expect(snapshot.sync.status).to.equal("ok");
  });
});

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

async function deleteDatabase(name: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () =>
      reject(request.error ?? new Error(`Failed deleting ${name}`));
    request.onblocked = () => reject(new Error(`Delete blocked for ${name}`));
  });
}
