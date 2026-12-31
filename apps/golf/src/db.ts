import { authClient } from "./features/auth/auth-client";
import { DB_NAME, golfSchema } from "./schema";
import { TenantData } from "../../shared/tenant-data";
export { prepareLegacyReplica } from "../../shared/migrate-local";

const SYNC_URL = (import.meta.env.VITE_SYNC_URL || "http://localhost:3001/v4/sync").replace(
  /\/v3\/sync$/,
  "/v4/sync",
);
export type DBInterface = ReturnType<ReturnType<typeof golfSchema>["build"]>;

export const tenantData = new TenantData<DBInterface>({
  auth: authClient,
  dbName: DB_NAME,
  eligible: [
    "shot_types",
    "clubs",
    "shot_log",
    "lag_putting_games",
    "golf_rounds",
    "golf_round_holes",
  ],
  guest: async () => {
    // Keep an existing unowned guest copy. Never expose a previous account's
    // legacy copy as anonymous data, and never delete it during initialization.
    const legacy = await golfSchema().withLocalDatabaseName("golf-v3").build().open();
    const owner = await legacy.table("user_settings").get("db_owner_user_id");
    if (!owner?.value) {
      return legacy;
    }
    await legacy.close();
    return golfSchema().withLocalDatabaseName("golf-guest").build().open();
  },
  build: (name, scope, headers) =>
    golfSchema()
      .withLocalDatabaseName(name)
      .withSyncRemote(SYNC_URL, { tenantId: scope.tenantId, upstreamChanges: true })
      .withSyncHeaders(headers)
      .withOnUnauthorized(async () => !!(await authClient.getToken({ forceRefresh: true })))
      .build(),
});

/** App acquisition resolves the URL once; SDK synced handles always have a tenant. */
export function get_DB(tenantId?: string): Promise<DBInterface> {
  return tenantData.get(tenantId);
}
