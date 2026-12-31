import { newDatabase, type RawRow } from "@maxhill/syncdb";
import { authClient } from "./auth";
import { TenantData } from "../../shared/tenant-data";

const DB_NAME = "projects";
const SYNC_URL = import.meta.env.VITE_SYNC_URL || "http://localhost:3001/v4/sync";

type Ordered = { position?: string; projectPosition?: { projectId: string; value: string } };

export type Task = Ordered & {
  _key: string;
  title: string;
  description: string;
  status: "todo" | "done";
  createdAt: string;
  projectId?: string;
};
export type Project = Ordered & {
  _key: string; title: string; description: string; createdAt: string;
};
export type Fragment = Ordered & { _key: string; text: string; archived: boolean; createdAt: string;
  projectId?: string };
export type TaskFragmentLink = {
  _key: string; taskId: string; fragmentId: string; linked: boolean;
};
export type DB = ReturnType<ReturnType<typeof schema>["build"]>;

export function taskFragmentKey(taskId: string, fragmentId: string): string {
  return JSON.stringify([taskId, fragmentId]);
}

function decodeLink(row: RawRow): TaskFragmentLink | undefined {
  const { _key, taskId, fragmentId, linked } = row;
  if (typeof taskId !== "string" || !taskId || typeof fragmentId !== "string" || !fragmentId ||
    typeof linked !== "boolean" || _key !== taskFragmentKey(taskId, fragmentId)) { return; }
  return { _key, taskId, fragmentId, linked };
}

/** Stable destination identities keep retries separate from pre-existing tenant items. */
export function copyProjectSnapshot(snapshot: Record<string, RawRow[]>, sourceId: string) {
  const key = (id: string) => JSON.stringify([sourceId, id]);
  const projects = new Set(snapshot["projects"]?.map((row) => row._key));
  const tasks = new Set(snapshot["tasks"]?.map((row) => row._key));
  const fragments = new Set(snapshot["fragments"]?.map((row) => row._key));
  return Object.fromEntries(Object.entries(snapshot).map(([table, rows]) => [table,
    rows.flatMap<RawRow>((row) => {
      if (table === "taskFragmentLinks") {
        const link = decodeLink(row);
        if (!link || !tasks.has(link.taskId) || !fragments.has(link.fragmentId)) { return []; }
        const taskId = key(link.taskId), fragmentId = key(link.fragmentId);
        return [{ ...link, _key: taskFragmentKey(taskId, fragmentId), taskId, fragmentId }];
      }
      const projectId = typeof row["projectId"] === "string" && projects.has(row["projectId"])
        ? key(row["projectId"]) : "";
      const position = positions(row).projectPosition;
      return [{ ...row, _key: key(row._key), projectId,
        projectPosition: position && projects.has(position.projectId)
          ? { ...position, projectId: key(position.projectId) } : null }];
    })]));
}

function isPosition(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]*[1-9a-f]$/.test(value);
}

function positions(row: RawRow): Ordered {
  const { position, projectPosition } = row;
  return {
    ...(isPosition(position) && { position }),
    ...(projectPosition && typeof projectPosition === "object" && "projectId" in projectPosition &&
      typeof projectPosition.projectId === "string" && "value" in projectPosition &&
      isPosition(projectPosition.value) ? { projectPosition: {
        projectId: projectPosition.projectId, value: projectPosition.value,
      } } : {}),
  };
}

function decodeTask(row: RawRow): Task | undefined {
  const { _key, title, description, status, createdAt } = row;
  if (typeof title !== "string" || !title.trim() || typeof description !== "string" ||
      (status !== "todo" && status !== "done") || typeof createdAt !== "string") {
    return undefined;
  }
  return { _key, title, description, status, createdAt, ...positions(row),
    ...(typeof row.projectId === "string" && row.projectId ? { projectId: row.projectId } : {}) };
}

function decodeProject(row: RawRow): Project | undefined {
  const { _key, title, description, createdAt } = row;
  if (typeof title !== "string" || !title.trim() || typeof description !== "string" ||
      typeof createdAt !== "string") { return undefined; }
  return { _key, title, description, createdAt, ...positions(row) };
}

function decodeFragment(row: RawRow): Fragment | undefined {
  const { _key, text, archived, createdAt } = row;
  if (typeof text !== "string" || !text.trim() || typeof archived !== "boolean" ||
      typeof createdAt !== "string") { return undefined; }
  return { _key, text, archived, createdAt, ...positions(row),
    ...(typeof row.projectId === "string" && row.projectId ? { projectId: row.projectId } : {}) };
}

function schema() {
  return newDatabase(DB_NAME)
    .addTable("tasks", { byCreatedAt: ["createdAt"] }, { decode: decodeTask })
    .addTable("projects", { byCreatedAt: ["createdAt"] }, { decode: decodeProject })
    .addTable("fragments", { byCreatedAt: ["createdAt"] }, { decode: decodeFragment })
    .addTable("taskFragmentLinks", { byTask: ["taskId"], byFragment: ["fragmentId"] },
      { decode: decodeLink });
}

export const tenantData = new TenantData<DB>({
  auth: authClient,
  dbName: DB_NAME,
  eligible: ["projects", "tasks", "fragments", "taskFragmentLinks"],
  copySnapshot: copyProjectSnapshot,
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
