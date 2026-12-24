import { authClient } from "./features/auth/auth-client";
import { DB_NAME, golfSchema } from "./schema";
import { TenantData } from "../../shared/tenant-data";
export { prepareLegacyReplica } from "../../shared/migrate-local";
import { runUpstreamSubscription, subscribeUrlFromSyncUrl } from "./upstream-subscribe";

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
      .withSyncRemote(SYNC_URL, { tenantId: scope.tenantId })
      .withSyncHeaders(headers)
      .withOnUnauthorized(async () => !!(await authClient.getToken({ forceRefresh: true })))
      .build()
      .open(),
  subscribe: (db, scope, sync, denied) => {
    const abort = new AbortController();
    const url = new URL(subscribeUrlFromSyncUrl(SYNC_URL, DB_NAME, db.clientId));
    url.searchParams.set("tenantId", scope.tenantId);
    const key = `${scope.userId}:${scope.tenantId}:${DB_NAME}:upstream`;
    void navigator.locks
      .request(key, { signal: abort.signal }, () =>
        runUpstreamSubscription({
          url: url.toString(),
          signal: abort.signal,
          getToken: async () => {
            const token = await authClient.getToken();
            return (await authClient.getStoredUserID()) === scope.userId ? token : null;
          },
          onUpstreamChange: sync,
          onCatchUp: sync,
          onDenied: denied,
          onUnauthorized: async () => !!(await authClient.getToken({ forceRefresh: true })),
        }),
      )
      .catch((error) => {
        if (!abort.signal.aborted) {console.warn("Subscription stopped", error);}
      });
    return () => abort.abort();
  },
});

/** App acquisition resolves the URL once; SDK synced handles always have a tenant. */
export function get_DB(tenantId?: string): Promise<DBInterface> {
  return tenantData.get(tenantId);
}
