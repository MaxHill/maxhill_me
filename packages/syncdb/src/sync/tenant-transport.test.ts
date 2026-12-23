import { afterEach, expect, it, vi } from "vitest";
import "fake-indexeddb/auto";
import { newDatabase } from "../crdtDatabase/builder.ts";

afterEach(() => vi.restoreAllMocks());
async function hash(parts: unknown[]) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(parts.join("|")),
  );
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

it("binds tenant transport, acknowledges writes and excludes local metadata", async () => {
  const db = await newDatabase("work")
    .withLocalDatabaseName(`transport:${crypto.randomUUID()}`)
    .withSyncRemote("https://sync.invalid/v4/sync", { tenantId: "team" })
    .addTable("objects", {})
    .build()
    .open();
  try {
    await db.write(async (tx) => {
      await tx.table("objects").set("id", { count: 7 });
      await tx.local.set("private-marker", { userId: "private-user" });
    });
    let responseTenant = "wrong-team";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const request = JSON.parse(init!.body as string);
      expect(request.tenantId).toBe("team");
      expect(request.wireVersion).toBe(4);
      expect(request.scopeHash).toBe(await hash(["team", request.requestHash]));
      expect(request.mutations).toHaveLength(1);
      expect(request.mutations[0].operation.fields).toEqual({ count: 7 });
      const responseHash = await hash([3, db.clientId, -1, 0, 1]);
      return Response.json({
        protocolVersion: 3,
        wireVersion: 4,
        tenantId: responseTenant,
        clientId: db.clientId,
        baseServerVersion: -1,
        latestServerVersion: 0,
        lastMutationID: 1,
        operations: [],
        responseHash,
        scopeHash: await hash([responseTenant, responseHash]),
      });
    });
    await expect(db.sync()).rejects.toThrow("tenant sync envelope");
    responseTenant = "team";
    await expect(db.sync()).resolves.toEqual({ clientId: db.clientId, lastMutationID: 1 });
    expect(await db.table("objects").get("id")).toEqual({ _key: "id", count: 7 });
    expect(await db.write((tx) => tx.local.get("private-marker"))).toEqual({
      userId: "private-user",
    });
  } finally {
    await db.close();
  }
});
