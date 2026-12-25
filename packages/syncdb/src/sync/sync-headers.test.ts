import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Sync } from "./index.ts";
import { ClientState } from "../indexeddb/clientState.ts";
import { RowStore } from "../indexeddb/rowStore.ts";
import { OperationLog } from "../indexeddb/operationLog.ts";
import "fake-indexeddb/auto";

describe("Sync headers provider", () => {
  let clientState: ClientState;
  let rowStore: RowStore;
  let operationLog: OperationLog;

  beforeEach(() => {
    clientState = new ClientState();
    rowStore = new RowStore();
    operationLog = new OperationLog();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("includes custom headers from provider in fetch request", async () => {
    const headersProvider = async () => ({
      Authorization: "Bearer test-token",
      "X-Custom": "value",
    });
    const sync = new Sync(clientState, rowStore, operationLog, headersProvider);

    const mockFetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      protocolVersion: 3,
      clientId: "client-1",
      baseServerVersion: 0,
      latestServerVersion: 1,
      lastMutationID: 0,
      responseHash: "abc",
      operations: [],
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));

    const request = {
      protocolVersion: 3 as const,
      clientId: "client-1",
      dbName: "test-db",
      clientLastMutationID: 0,
      mutations: [],
      lastSeenServerVersion: 0,
      requestHash: "hash",
    };

    await sync.sendSyncRequest("http://localhost/sync", request);

    expect(mockFetch).toHaveBeenCalledWith("http://localhost/sync", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer test-token",
        "X-Custom": "value",
      },
      body: JSON.stringify(request),
    });
  });
});

it.each([
  ["text/plain; charset=utf-8", "token audience mismatch", "token audience mismatch"],
  ["application/json", '{"error":"missing authorization header"}', "missing authorization header"],
  ["text/html", "<html>Proxy error</html>", "Unknown error"],
])("reports a %s authentication failure", async (contentType, body, message) => {
  const sync = new Sync(new ClientState(), new RowStore(), new OperationLog());
  const mockFetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(body, {
    status: 401,
    headers: { "Content-Type": contentType },
  }));
  try {
    await expect(sync.sendSyncRequest("https://sync.invalid/v4/sync", {
      protocolVersion: 3,
      clientId: "client-1",
      dbName: "projects",
      clientLastMutationID: 0,
      mutations: [],
      lastSeenServerVersion: 0,
      requestHash: "hash",
    })).rejects.toThrow(`Sync failed (401): ${message}`);
  } finally {
    mockFetch.mockRestore();
  }
});
