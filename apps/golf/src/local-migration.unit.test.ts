import { expect, it } from "vitest";
import { newDatabase } from "@maxhill/syncdb";
import { prepareLegacyReplica } from "../../shared/migrate-local";

it("preserves client identity and pending state in an exclusive legacy copy", async () => {
  const sourceName = `legacy-${crypto.randomUUID()}`;
  const userId = `user-${crypto.randomUUID()}`,
    tenantId = crypto.randomUUID();
  const schema = () => newDatabase("work").addTable("objects", {}).addTable("meta", {});
  const source = await schema().withLocalDatabaseName(sourceName).build().open();
  let destination: typeof source | undefined;
  try {
    await source.table("meta").set("owner", { userID: userId });
    const receipt = await source.table("objects").set("id", { value: 17 });
    const name = await prepareLegacyReplica({ sourceName, userId, tenantId, dbName: "work" });
    destination = await schema().withLocalDatabaseName(name).build().open();
    expect(destination.clientId).toBe(source.clientId);
    expect(await destination.snapshot(["objects"])).toEqual(
      await source.snapshot(["objects"]),
    );
    expect((await destination.table("objects").set("next", { value: 19 })).mutationID).toBe(
      receipt.mutationID + 1,
    );
    expect(await source.table("objects").get("next")).toBeUndefined();
    await expect(
      prepareLegacyReplica({ sourceName, userId, tenantId, dbName: "work" }),
    ).rejects.toThrow();
  } finally {
    await source.close();
    await destination?.close();
  }
});
