import { afterEach, describe, expect, it, vi } from "vitest";
import { TableSubscriptions } from "./tableSubscriptions";

const created: TableSubscriptions[] = [];

/** One per test, on its own channel. Two on the same name stand in for two tabs. */
function newSubscriptions(name = `test-${crypto.randomUUID()}`): TableSubscriptions {
  const subscriptions = new TableSubscriptions(name);
  subscriptions.open();
  created.push(subscriptions);
  return subscriptions;
}

/**
 * Resolves once every event notified before the call has been delivered:
 * a channel delivers one sender's messages in order.
 */
function delivered(subscriptions: TableSubscriptions): Promise<void> {
  return new Promise((resolve) => {
    const unsubscribe = subscriptions.subscribe("__barrier__", () => {
      unsubscribe();
      resolve();
    });
    subscriptions.notify("__barrier__", "local");
  });
}

/** Events a handler received, without the barrier events it also hears. */
function eventsOf(handler: ReturnType<(typeof vi)["fn"]>) {
  return handler.mock.calls
    .map(([event]) => event)
    .filter((event) => event.table !== "__barrier__");
}

// Suite registration groups related tests; individual tests remain line-limited.
// eslint-disable-next-line max-lines-per-function
describe("TableSubscriptions", () => {
  afterEach(() => {
    for (const subscriptions of created.splice(0)) {
      subscriptions.close();
    }
  });

  it("should subscribe and unsubscribe using cleanup function", () => {
    const tableSubscriptions = newSubscriptions();
    const handler = vi["fn"]();

    const unsubscribe = tableSubscriptions.subscribe("users", handler);
    expect(tableSubscriptions.subscriptions.get("users")?.length).toBe(1);

    unsubscribe();
    expect(tableSubscriptions.subscriptions.get("users")).toBeUndefined();
  });

  it("should prevent duplicate subscriptions", () => {
    const tableSubscriptions = newSubscriptions();
    const handler = vi["fn"]();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    tableSubscriptions.subscribe("users", handler);
    tableSubscriptions.subscribe("users", handler);

    expect(tableSubscriptions.subscriptions.get("users")?.length).toBe(1);
    expect(warnSpy).toHaveBeenCalledWith('Handler already subscribed to table "users"');

    warnSpy.mockRestore();
  });

  it("should clean up empty arrays after last unsubscribe", () => {
    const tableSubscriptions = newSubscriptions();
    const unsubscribe1 = tableSubscriptions.subscribe("users", vi["fn"]());
    const unsubscribe2 = tableSubscriptions.subscribe("users", vi["fn"]());

    unsubscribe1();
    expect(tableSubscriptions.subscriptions.get("users")?.length).toBe(1);

    unsubscribe2();
    expect(tableSubscriptions.subscriptions.get("users")).toBeUndefined();
  });

  it("should notify all subscribers asynchronously with source", async () => {
    const tableSubscriptions = newSubscriptions();
    const handler1 = vi["fn"]();
    const handler2 = vi["fn"]();

    tableSubscriptions.subscribe("users", handler1);
    tableSubscriptions.subscribe("users", handler2);

    tableSubscriptions.notify("users", "local");
    expect(handler1).toHaveBeenCalledTimes(0);

    await delivered(tableSubscriptions);

    expect(handler1).toHaveBeenCalledTimes(1);
    expect(handler1).toHaveBeenCalledWith({ table: "users", source: "local" });
    expect(handler2).toHaveBeenCalledTimes(1);
  });

  it("should deliver local and remote as separate events for the same table", async () => {
    const tableSubscriptions = newSubscriptions();
    const handler = vi["fn"]();

    tableSubscriptions.subscribe("users", handler);

    tableSubscriptions.notify("users", "local");
    tableSubscriptions.notify("users", "remote");

    await delivered(tableSubscriptions);

    expect(handler).toHaveBeenCalledTimes(2);
    expect(handler).toHaveBeenCalledWith({ table: "users", source: "local" });
    expect(handler).toHaveBeenCalledWith({ table: "users", source: "remote" });
  });

  it("should only notify subscribers of the specified table", async () => {
    const tableSubscriptions = newSubscriptions();
    const usersHandler = vi["fn"]();
    const postsHandler = vi["fn"]();

    tableSubscriptions.subscribe("users", usersHandler);
    tableSubscriptions.subscribe("posts", postsHandler);

    tableSubscriptions.notify("users", "local");
    await delivered(tableSubscriptions);

    expect(usersHandler).toHaveBeenCalledTimes(1);
    expect(postsHandler).toHaveBeenCalledTimes(0);
  });

  it("should filter table subscribers by source", async () => {
    const tableSubscriptions = newSubscriptions();
    const localOnly = vi["fn"]();
    const remoteOnly = vi["fn"]();
    const all = vi["fn"]();

    tableSubscriptions.subscribe("users", localOnly, "local");
    tableSubscriptions.subscribe("users", remoteOnly, "remote");
    tableSubscriptions.subscribe("users", all, "all");

    tableSubscriptions.notify("users", "local");
    await delivered(tableSubscriptions);

    expect(localOnly).toHaveBeenCalledTimes(1);
    expect(remoteOnly).toHaveBeenCalledTimes(0);
    expect(all).toHaveBeenCalledTimes(1);

    tableSubscriptions.notify("users", "remote");
    await delivered(tableSubscriptions);

    expect(localOnly).toHaveBeenCalledTimes(1);
    expect(remoteOnly).toHaveBeenCalledTimes(1);
    expect(all).toHaveBeenCalledTimes(2);
  });

  it("should notify database-level subscribers for any table", async () => {
    const tableSubscriptions = newSubscriptions();
    const dbHandler = vi["fn"]();

    tableSubscriptions.subscribeDatabase(dbHandler);

    tableSubscriptions.notify("users", "local");
    tableSubscriptions.notify("posts", "remote");
    await delivered(tableSubscriptions);

    expect(eventsOf(dbHandler)).toEqual([
      { table: "users", source: "local" },
      { table: "posts", source: "remote" },
    ]);
  });

  it("should filter database-level subscribers by source", async () => {
    const tableSubscriptions = newSubscriptions();
    const localOnly = vi["fn"]();

    tableSubscriptions.subscribeDatabase(localOnly, "local");

    tableSubscriptions.notify("users", "remote");
    tableSubscriptions.notify("users", "local");
    await delivered(tableSubscriptions);

    expect(eventsOf(localOnly)).toEqual([{ table: "users", source: "local" }]);
  });

  it("should isolate errors in one handler from others", async () => {
    const tableSubscriptions = newSubscriptions();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const handler1 = vi["fn"]();
    const handler2 = vi["fn"](() => {
      throw new Error("Failed");
    });
    const handler3 = vi["fn"]();

    tableSubscriptions.subscribe("users", handler1);
    tableSubscriptions.subscribe("users", handler2);
    tableSubscriptions.subscribe("users", handler3);

    tableSubscriptions.notify("users", "local");
    await delivered(tableSubscriptions);

    expect(handler1).toHaveBeenCalledTimes(1);
    expect(handler2).toHaveBeenCalledTimes(1);
    expect(handler3).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalled();

    errorSpy.mockRestore();
  });

  it("should handle unsubscribe during notification", async () => {
    const tableSubscriptions = newSubscriptions();
    const handler = vi["fn"](() => {
      unsubscribe?.();
    });

    const unsubscribe = tableSubscriptions.subscribe("users", handler);

    tableSubscriptions.notify("users", "local");
    await delivered(tableSubscriptions);
    expect(handler).toHaveBeenCalledTimes(1);

    tableSubscriptions.notify("users", "local");
    await delivered(tableSubscriptions);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("should not throw when notifying table with no subscribers", async () => {
    const tableSubscriptions = newSubscriptions();

    expect(() => tableSubscriptions.notify("nonexistent", "local")).not.toThrow();
    await delivered(tableSubscriptions);
  });

  it("should deliver events to another instance on the same database name", async () => {
    const name = `test-${crypto.randomUUID()}`;
    const writer = newSubscriptions(name);
    const otherTab = newSubscriptions(name);
    const unrelated = newSubscriptions();
    const otherTabHandler = vi["fn"]();
    const unrelatedHandler = vi["fn"]();
    otherTab.subscribe("users", otherTabHandler);
    unrelated.subscribe("users", unrelatedHandler);

    writer.notify("users", "local");
    await delivered(writer);
    await delivered(otherTab);

    expect(otherTabHandler).toHaveBeenCalledWith({ table: "users", source: "local" });
    expect(unrelatedHandler).toHaveBeenCalledTimes(0);
  });
});
