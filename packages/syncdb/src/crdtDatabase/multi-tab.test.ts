import { afterEach, describe, expect, it, vi } from "vitest";
import "fake-indexeddb/auto";
import { newDatabase } from "./builder.ts";
import type { TableChangeEvent } from "../tableSubscriptions.ts";

// Two databases opened on the same local name stand in for two browser tabs.
describe("CRDTDatabase across tabs", () => {
  const opened: Array<{ close(): Promise<void> }> = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const db of opened.splice(0)) {
      await db.close().catch(() => {});
    }
  });

  function openTab(name: string, indexes: Record<string, string[]> = {}) {
    return newDatabase(name).withClientId("c1").addTable("users", indexes).build().open();
  }

  it("tells other tabs about a write as a local change", async () => {
    const name = `tabs-${crypto.randomUUID()}`;
    const writer = await openTab(name);
    const reader = await openTab(name);
    opened.push(writer, reader);

    const received = new Promise<TableChangeEvent>((resolve) => {
      reader.subscribe(resolve);
    });
    await writer.table("users").setRow("u1", { name: "Ada" });

    expect(await received).toEqual({ table: "users", source: "local" });
    await expect(reader.table("users").get("u1")).resolves.toMatchObject({ name: "Ada" });
  }, 2_000);

  it("lets another tab add an index while this tab is open", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const name = `tabs-${crypto.randomUUID()}`;
    const oldTab = await openTab(name);
    opened.push(oldTab);

    const newTab = await openTab(name, { byName: ["name"] });
    opened.push(newTab);

    await newTab.table("users").setRow("u1", { name: "Ada" });
    await expect(newTab.table("users").get("u1")).resolves.toMatchObject({ name: "Ada" });
  }, 2_000);
});
