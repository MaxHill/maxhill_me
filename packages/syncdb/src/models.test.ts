import { afterEach, describe, expect, it } from "vitest";
import "fake-indexeddb/auto";
import { newDatabase } from "./crdtDatabase/builder.ts";
import { exact } from "./indexes.ts";
import type { RawRow } from "./types.ts";

type Habit = { _key: string; name: string };
type Checkin = { _key: string; habitId: string; date: string };

const decodeHabit = ({ _key, name }: RawRow): Habit | undefined =>
  typeof name === "string" ? { _key, name } : undefined;
const decodeCheckin = ({ _key, habitId, date }: RawRow): Checkin | undefined =>
  typeof habitId === "string" && typeof date === "string" ? { _key, habitId, date } : undefined;

function open() {
  return newDatabase("models")
    .addTable("habits", { byName: ["name"] }, { decode: decodeHabit })
    .addTable("checkins", { byHabitId: ["habitId"], byDate: ["date"] }, { decode: decodeCheckin })
    .addRelation({
      child: "checkins",
      field: "habitId",
      as: "habit",
      parent: "habits",
      inverse: "checkins",
    })
    .build()
    .open();
}

describe("typed tables", () => {
  let db: Awaited<ReturnType<typeof open>>;

  afterEach(async () => {
    await db.close();
    indexedDB.deleteDatabase("models");
  });

  it("hides rows the decoder rejects from get, query, and index queries", async () => {
    db = await open();
    const habits = db.table("habits");
    await habits.setRow("run", { name: "Run", extra: 1 } as never);
    // A row holding only a field another replica wrote after a delete.
    await habits.setRow("ghost", { position: 3 } as never);
    await db.table("checkins").setRow("c1", { habitId: "run", date: "2026-12-01" });
    await db.table("checkins").setRow("no-date", { habitId: "run" } as never);

    expect(await habits.get("run")).toEqual({ _key: "run", name: "Run" });
    expect(await habits.get("ghost")).toBeUndefined();
    const all = [];
    for await (const habit of habits.query()) {
      all.push(habit._key);
    }
    expect(all).toEqual(["run"]);
    const checkins = [];
    for await (const checkin of db.table("checkins").index("byHabitId").query(exact("run"))) {
      checkins.push(checkin._key);
    }
    expect(checkins).toEqual(["c1"]);
  });

  it("embeds children and parents through every read", async () => {
    db = await open();
    await db.table("habits").setRow("run", { name: "Run" });
    await db.table("habits").setRow("read", { name: "Read" });
    await db.table("habits").setRow("swim", { name: "Swim" });
    await db.table("checkins").setRow("c1", { habitId: "run", date: "2026-12-01" });
    await db.table("checkins").setRow("c2", { habitId: "run", date: "2026-12-02" });
    await db.table("checkins").setRow("c3", { habitId: "read", date: "2026-12-03" });
    await db.table("checkins").setRow("c4", { habitId: "deleted", date: "2026-12-04" });

    const habits = [];
    for await (const habit of db.table("habits").include("checkins").index("byName").query()) {
      habits.push([habit.name, habit.checkins.map((checkin) => checkin._key)]);
    }
    expect(habits).toEqual([
      ["Read", ["c3"]],
      ["Run", ["c1", "c2"]],
      ["Swim", []],
    ]);

    const checkins = db.table("checkins").include("habit");
    expect((await checkins.get("c3"))?.habit).toEqual({ _key: "read", name: "Read" });
    expect((await checkins.get("c4"))?.habit).toBeUndefined();
    const parents = [];
    for await (const checkin of checkins.query()) {
      parents.push(checkin.habit?._key);
    }
    expect(parents).toEqual(["run", "run", "read", undefined]);
  });

  it("refuses to write a relation as a field", async () => {
    db = await open();
    const run = { _key: "run", name: "Run", checkins: [] };
    await expect(db.table("habits").setRow("run", run)).rejects.toThrow(/relation/);
  });
});
