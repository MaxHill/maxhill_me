import { newDatabase, type RawRow } from "@maxhill/syncdb";
import { promisifyIDBRequest } from "@maxhill/stdx";
import { authClient } from "./auth";

const SYNC_URL = import.meta.env.VITE_SYNC_URL || "http://localhost:3001/v3/sync";
const DB_NAME = "streaks";
const SYNC_INTERVAL_MS = 60_000;
const LOCAL_SYNC_DEBOUNCE_MS = 1_000;

export type DB = Awaited<ReturnType<typeof build>>;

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

let databasePromise: Promise<DB> | undefined;
let stopSync: (() => void) | undefined;

/** The local database for the signed-in user (or guest), opened once and shared. */
export function getDB(): Promise<DB> {
  databasePromise ??= openForCurrentUser();
  return databasePromise;
}

// Signing in or out switches whose data this browser holds. The router
// remounts the page afterwards, which reopens the database.
authClient.onAuthChange(() => {
  stopSync?.();
  const previous = databasePromise;
  databasePromise = undefined;
  void previous?.then((database) => database.close());
});

function build() {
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
    .addTable("meta", {}, { decode: decodeMeta })
    .withSyncRemote(SYNC_URL)
    .withSyncHeaders(async (): Promise<Record<string, string>> => {
      const token = await authClient.getToken();
      return token ? { Authorization: `Bearer ${token}` } : {};
    })
    .withOnUnauthorized(async () => {
      if (await authClient.getToken({ forceRefresh: true })) {
        return true;
      }
      await authClient.logout();
      return false;
    })
    .build()
    .open();
}

/**
 * Guest data becomes the first signed-in user's. When another user signs
 * in, drop the local copy so one user's habits never sync to another.
 */
async function openForCurrentUser(): Promise<DB> {
  const userID = authClient.getStoredUserID();
  let database = await build();
  const owner = (await database.table("meta").get("owner"))?.userID;
  if (userID && owner && owner !== userID) {
    await database.close();
    await promisifyIDBRequest(indexedDB.deleteDatabase(DB_NAME));
    database = await build();
  }
  if (userID && owner !== userID) {
    await database.table("meta").setRow("owner", { userID });
  }
  stopSync = startSync(database);
  return database;
}

/** Sync on start, shortly after local writes, every minute, and when the tab returns. */
function startSync(database: DB): () => void {
  let running = false;
  let again = false;
  let timeout: number | undefined;

  const sync = async () => {
    if (running) {
      again = true;
      return;
    }
    if (!(await authClient.getToken())) {
      return;
    }
    running = true;
    try {
      do {
        again = false;
        await database.sync().catch((error) => console.warn("Sync failed", error));
      } while (again);
    } finally {
      running = false;
    }
  };
  const syncSoon = () => {
    clearTimeout(timeout);
    timeout = window.setTimeout(() => void sync(), LOCAL_SYNC_DEBOUNCE_MS);
  };
  const syncWhenVisible = () => {
    if (document.visibilityState === "visible") {
      void sync();
    }
  };
  const runSync = () => void sync();

  const unsubscribe = database.subscribe(syncSoon, "local");
  const interval = window.setInterval(runSync, SYNC_INTERVAL_MS);
  document.addEventListener("visibilitychange", syncWhenVisible);
  window.addEventListener("online", runSync);
  runSync();

  return () => {
    unsubscribe();
    clearTimeout(timeout);
    clearInterval(interval);
    document.removeEventListener("visibilitychange", syncWhenVisible);
    window.removeEventListener("online", runSync);
  };
}
