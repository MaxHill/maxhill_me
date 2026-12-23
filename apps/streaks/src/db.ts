import { newDatabase, type RawRow } from "@maxhill/syncdb";
import { authClient } from "./auth";
import { TenantData } from "../../shared/tenant-data";
export { prepareLegacyReplica } from "../../shared/migrate-local";

const SYNC_URL = (import.meta.env.VITE_SYNC_URL || "http://localhost:3001/v4/sync").replace(
  /\/v3\/sync$/,
  "/v4/sync",
);
const DB_NAME = "streaks";

export type DB = ReturnType<ReturnType<typeof schema>["build"]>;

export type Habit = {
  _key: string;
  name: string;
  /** How many times a week the habit should be done. */
  timesPerWeek: number;
  createdAt: string;
  /**
   * Where the habit sorts on the overview, lowest first. Habits without one
   * sort by creation time, in the same milliseconds scale.
   */
  position?: number;
};

/**
 * One time a habit was done. A day can have several. Each registration is
 * its own row, so two devices that register on the same day keep both.
 */
export type Checkin = {
  _key: string;
  habitId: string;
  /** Local date, YYYY-MM-DD. */
  date: string;
  /** ISO time it was registered. Rows from before this field have none. */
  createdAt?: string;
};

/** Facts about this local database. The `owner` row holds whose data it is. */
type Meta = { _key: string; userID?: string };

/** A habit read with `include("checkins")`. */
export type HabitWithCheckins = Habit & { checkins: Checkin[] };

/**
 * Rows merge field by field, so a habit deleted on one device and moved on
 * another comes back holding only `position`. Hide rows like that.
 */
function decodeHabit(row: RawRow): Habit | undefined {
  const { _key, name, timesPerWeek, createdAt, position } = row;
  if (
    typeof name !== "string" ||
    typeof timesPerWeek !== "number" ||
    typeof createdAt !== "string"
  ) {
    return undefined;
  }
  return {
    _key,
    name,
    timesPerWeek,
    createdAt,
    ...(typeof position === "number" && { position }),
  };
}

function decodeMeta({ _key, userID }: RawRow): Meta {
  return { _key, ...(typeof userID === "string" && { userID }) };
}

function decodeCheckin(row: RawRow): Checkin | undefined {
  const { _key, habitId, date, createdAt } = row;
  if (typeof habitId !== "string" || typeof date !== "string") {
    return undefined;
  }
  return { _key, habitId, date, ...(typeof createdAt === "string" && { createdAt }) };
}

function schema() {
  return newDatabase(DB_NAME)
    .addTable("habits", { byCreatedAt: ["createdAt"] }, { decode: decodeHabit })
    .addTable("checkins", { byHabitId: ["habitId"] }, { decode: decodeCheckin })
    .addRelation({
      child: "checkins",
      field: "habitId",
      as: "habit",
      parent: "habits",
      inverse: "checkins",
    })
    .addTable("meta", {}, { decode: decodeMeta });
}

export const tenantData = new TenantData<DB>({
  auth: authClient,
  dbName: DB_NAME,
  eligible: ["habits", "checkins"],
  guest: async () => {
    const legacy = await schema().withLocalDatabaseName(DB_NAME).build().open();
    if (!(await legacy.table("meta").get("owner"))?.userID) {
      return legacy;
    }
    await legacy.close();
    return schema().withLocalDatabaseName("streaks-guest").build().open();
  },
  build: (name, scope, headers) =>
    schema()
      .withLocalDatabaseName(name)
      .withSyncRemote(SYNC_URL, { tenantId: scope.tenantId })
      .withSyncHeaders(headers)
      .withOnUnauthorized(async () => !!(await authClient.getToken({ forceRefresh: true })))
      .build()
      .open(),
});

export function getDB(tenantId?: string): Promise<DB> {
  return tenantData.get(tenantId);
}
