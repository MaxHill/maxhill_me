import { CRDTDatabase, newDatabase } from "@maxhill/syncdb";
import { promisifyIDBRequest } from "@maxhill/stdx";
import { authClient } from "./features/auth/auth-client";
import { UserSettingsService } from "./features/user-settings/user-settings-service";
import { reconcileDatabaseOwnership } from "./db-ownership";

const SYNC_SERVER_URL = import.meta.env.VITE_SYNC_SERVER_URL || "http://localhost:3001";
export const DB_NAME = "golf";
const LOCAL_DB_NAME = "golf-v3";

export type GolfDBSchema = {
  shot_types: {};
  clubs: {};
  shot_log: {};
  lag_putting_games: { byCreatedAt: string[] };
  user_settings: {};
  golf_rounds: { byStartedAt: string[] };
  golf_round_holes: {
    byRoundId: string[];
    byRoundAndHole: string[];
  };
};

export type DBInterface = CRDTDatabase<GolfDBSchema>;

export async function openDatabaseForUser(
  currentUserID: string | null,
): Promise<DBInterface> {
  const db = await buildAndOpenDatabase();
  const settings = new UserSettingsService(db);
  const storedOwnerUserID = await settings.getDatabaseOwnerUserID();

  const result = await reconcileDatabaseOwnership({
    context: db,
    currentUserID,
    storedOwnerUserID,
    claimOwnerUserID: async (candidateDb, userID) => {
      const ownerSettings = new UserSettingsService(candidateDb);
      await ownerSettings.setDatabaseOwnerUserID(userID);
    },
    resetForNewOwner: async (candidateDb, userID) => {
      await candidateDb.close();
      await deleteLocalDatabase(LOCAL_DB_NAME);
      const replacementDb = await buildAndOpenDatabase();
      const replacementSettings = new UserSettingsService(replacementDb);
      await replacementSettings.setDatabaseOwnerUserID(userID);
      return replacementDb;
    },
  });

  return result.context;
}

function buildAndOpenDatabase(): Promise<DBInterface> {
  return newDatabase(DB_NAME)
    .withLocalDatabaseName(LOCAL_DB_NAME)
    .addTable("shot_types", {})
    .addTable("clubs", {})
    .addTable("shot_log", {})
    .addTable("lag_putting_games", { byCreatedAt: ["createdAt"] })
    .addTable("user_settings", {})
    .addTable("golf_rounds", { byStartedAt: ["startedAt"] })
    .addTable("golf_round_holes", {
      byRoundId: ["roundId"],
      byRoundAndHole: ["roundId", "holeNumber"],
    })
    .withSyncServer(SYNC_SERVER_URL)
    .withSyncHeaders(async () => {
      const token = await authClient.getToken();
      if (!token) {
        return null;
      }
      return { Authorization: `Bearer ${token}` };
    })
    .withOnUnauthorized(async () => {
      const token = await authClient.getToken({ forceRefresh: true });
      if (token) {
        return true;
      }
      await authClient.logout();
      return false;
    })
    .build()
    .open();
}

async function deleteLocalDatabase(name: string): Promise<void> {
  const request = indexedDB.deleteDatabase(name);
  request.onblocked = () => {
    console.warn(`Close other Golf tabs to finish replacing local database '${name}'.`);
  };
  await promisifyIDBRequest(request);
}
