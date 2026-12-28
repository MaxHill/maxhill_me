import type { DB, Project, Task } from "./db";
import { ordered } from "./order";

async function readSummary(db: DB) {
  const projects: Project[] = [];
  const counts = new Map<string, {
    total: number; done: number; fragments: number; next: string;
  }>();
  const pending = new Map<string, Task[]>();
  for await (const project of db.table("projects").index("byCreatedAt").query()) {
    projects.push(project);
    counts.set(project._key, { total: 0, done: 0, fragments: 0, next: "" });
    pending.set(project._key, []);
  }
  let open = 0, fragments = 0;
  for await (const task of db.table("tasks").index("byCreatedAt").query()) {
    if (task.status === "todo") { open++; }
    if (!task.projectId) { continue; }
    const count = counts.get(task.projectId);
    if (!count) { continue; }
    count.total++;
    if (task.status === "done") { count.done++; }
    else { pending.get(task.projectId)!.push(task); }
  }
  for (const [id, tasks] of pending) {
    counts.get(id)!.next = ordered(tasks, "tasks", id)[0]?.title ?? "";
  }
  for await (const fragment of db.table("fragments").index("byCreatedAt").query()) {
    if (fragment.archived) { continue; }
    fragments++;
    const count = fragment.projectId && counts.get(fragment.projectId);
    if (count) { count.fragments++; }
  }
  return { projects: ordered(projects, "projects"), counts, open, fragments };
}

export type ProjectSummary = Awaited<ReturnType<typeof readSummary>>;

// Share a read across subscribers to the same change, never across separate writes.
const summaries = new WeakMap<DB, Promise<ProjectSummary>>();
export function projectSummary(db: DB) {
  let summary = summaries.get(db);
  if (!summary) {
    summary = readSummary(db);
    summaries.set(db, summary);
    queueMicrotask(() => summaries.delete(db));
  }
  return summary;
}
