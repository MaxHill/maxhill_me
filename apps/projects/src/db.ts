import { newDatabase, type RawRow } from "@maxhill/syncdb";
import { authClient } from "./auth";
import { TenantData } from "../../shared/tenant-data";

const DB_NAME = "projects";
const SYNC_URL = import.meta.env.VITE_SYNC_URL || "http://localhost:3001/v4/sync";

export type Task = {
  _key: string;
  title: string;
  description: string;
  status: "todo" | "done";
  createdAt: string;
};
export type DB = ReturnType<ReturnType<typeof schema>["build"]>;

function decodeTask(row: RawRow): Task | undefined {
  const { _key, title, description, status, createdAt } = row;
  if (typeof title !== "string" || !title.trim() || typeof description !== "string" ||
      (status !== "todo" && status !== "done") || typeof createdAt !== "string") {
    return undefined;
  }
  return { _key, title, description, status, createdAt };
}

function schema() {
  return newDatabase(DB_NAME)
    .addTable("tasks", { byCreatedAt: ["createdAt"] }, { decode: decodeTask });
}

export const tenantData = new TenantData<DB>({
  auth: authClient,
  dbName: DB_NAME,
  eligible: ["tasks"],
  guest: () => schema().withLocalDatabaseName("projects-guest").build().open(),
  build: (name, scope, headers) => schema()
    .withLocalDatabaseName(name)
    .withSyncRemote(SYNC_URL, { tenantId: scope.tenantId })
    .withSyncHeaders(headers)
    .withOnUnauthorized(async () => !!(await authClient.getToken({ forceRefresh: true })))
    .build().open(),
});

export function getDB(): Promise<DB> {
  return tenantData.get();
}
