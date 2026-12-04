import { describe, expect, it, vi } from "vitest";
import "fake-indexeddb/auto";
import { newDatabase } from "./builder.ts";

describe("withSyncRemote compatibility", () => {
  it("normalizes legacy /v3/sync URL to sync server base", async () => {
    const dbName = `sync-compat-${crypto.randomUUID()}`;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const request = JSON.parse(String(init?.body)) as {
        clientId: string;
        clientLastMutationID: number;
        lastSeenServerVersion: number;
      };
      return new Response(
        JSON.stringify({
          protocolVersion: 3,
          clientId: request.clientId,
          baseServerVersion: request.lastSeenServerVersion,
          latestServerVersion: request.lastSeenServerVersion,
          lastMutationID: request.clientLastMutationID,
          responseHash: "hash",
          operations: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const db = await newDatabase(dbName)
      .withSyncRemote("https://sync.example.com/prefix/v3/sync")
      .withClientId("client-test")
      .withSyncHeaders(async () => ({}))
      .addTable("users", {})
      .build()
      .open();

    await db.sync();
    await db.close();

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://sync.example.com/prefix/v3/sync",
      expect.objectContaining({ method: "POST" }),
    );
  });
});
