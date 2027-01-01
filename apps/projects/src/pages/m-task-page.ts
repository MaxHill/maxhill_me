import { MElement } from "@maxhill/web-component-utils";
import { pixelBurst } from "@maxhill/web-component-utils/pixel-burst";
import { html, render } from "lit-html";
import { getDB, type DB, type Task, type Project } from "../db";
import { page, pathKey } from "../parts/page";
import { taskForm } from "../parts/task-form";
import { offerUndo } from "../parts/notice";
import { picker } from "../parts/picker";
import { goTo, PageCommands } from "../page-commands";
import { playCompletionReward } from "@maxhill/button-sounds/reward";

export class MTaskPage extends MElement {
  static tagName = "m-task-page";
  static observedAttributes = ["task-key", "return-path"];
  private db!: DB;
  private task: Task | undefined;
  private unsubscribe?: () => void;
  private commands = new PageCommands();
  private drafts: Partial<Pick<Task, "title" | "description">> = {};
  private timer: number | undefined;
  private version = 0;
  private loaded = false;
  private message = "";
  private projects: Project[] = [];
  private failed = false;
  private error = false;
  private deleting = false;

  async connectedCallback() {
    this.render();
    try {
      this.db = await getDB();
      if (!this.isConnected) { return; }
      this.unsubscribe = this.db.subscribe(() => void this.load());
      await this.load();
    } catch (error) {
      this.failed = this.error = true;
      this.message = `Could not open task: ${String(error)}`;
      this.render();
    }
  }

  attributeChangedCallback(name: string) {
    if (!this.db) { return; }
    if (name === "return-path") { this.render(); return; }
    clearTimeout(this.timer);
    void this.save();
    this.drafts = {};
    this.task = undefined;
    this.loaded = false;
    this.message = "";
    this.failed = this.error = false;
    this.render();
    void this.load();
  }

  disconnectedCallback() {
    clearTimeout(this.timer);
    void this.save();
    this.unsubscribe?.();
    this.commands.clear();
    this.version++;
  }

  private async load() {
    const version = ++this.version;
    const task = await this.db.table("tasks").get(this.getAttribute("task-key")!);
    const projects: Project[] = [];
    for await (const project of this.db.table("projects").index("byCreatedAt").query()) {
      projects.push(project);
    }
    if (!this.isConnected || version !== this.version || this.deleting) { return; }
    this.task = task ? { ...task, ...this.drafts } : undefined;
    this.projects = projects;
    this.loaded = true;
    this.render();
  }

  private change = (field: "title" | "description", value: string, immediate: boolean) => {
    if (value === this.task?.[field] && this.drafts[field] === undefined) { return; }
    this.drafts[field] = value;
    clearTimeout(this.timer);
    const invalid = field === "title" && !value.trim();
    this.setMessage(invalid
      ? "A title is required. Your previous title is retained."
      : "Saving on this device…", invalid);
    if (immediate) { void this.save(); }
    else { this.timer = window.setTimeout(() => void this.save(), 400); }
  };

  private setMessage(message: string, error = false) {
    this.message = message;
    this.error = error;
    const status = this.querySelector(".save-status");
    if (status) { status.textContent = message; status.setAttribute("data-error", String(error)); }
  }

  private async save() {
    if (!this.task || !this.db || this.deleting) { return; }
    const task = this.task;
    const captured = { ...this.drafts };
    const changes = { ...captured };
    if (changes.title !== undefined) {
      if (!changes.title.trim()) { delete changes.title; }
      else { changes.title = changes.title.trim(); }
    }
    if (!Object.keys(changes).length) { return; }
    try {
      await this.db.table("tasks").set(task._key, changes);
      if (this.task?._key !== task._key) { return; }
      for (const field of ["title", "description"] as const) {
        if (changes[field] !== undefined && this.drafts[field] === captured[field]) {
          delete this.drafts[field];
        }
      }
      const invalid = this.drafts.title !== undefined && !this.drafts.title.trim();
      this.setMessage(invalid
        ? "A title is required. Your previous title is retained."
        : "Saved on this device. Changes sync when connected.", invalid);
    } catch (error) {
      if (this.task?._key === task._key) {
        this.setMessage(`Could not save: ${String(error)}. Your edit is still in the form.`, true);
      }
    }
  }

  private status = async (status: Task["status"]) => {
    if (!this.task || this.task.status === status) { return; }
    const completed = this.task.status !== "done" && status === "done";
    const origin = this.querySelector('[role="combobox"][aria-label="Status"]')
      ?.getBoundingClientRect();
    const task = this.task;
    const previous = task.status;
    task.status = status;
    this.render();
    try {
      await this.db.table("tasks").set(task._key, { status });
      if (completed) {
        playCompletionReward();
        if (origin && this.isConnected) { pixelBurst(origin); }
      }
      offerUndo(this, this.db, { ...task, status });
      this.setMessage("Saved on this device. Changes sync when connected.");
    } catch (error) {
      if (this.task === task) {
        task.status = previous;
        this.render();
      }
      this.setMessage(`Could not change status: ${String(error)}. Try again.`, true);
    }
  };

  private deleteTask = async () => {
    const task = this.task;
    if (!task || this.deleting || !confirm(`Delete “${task.title}”? This cannot be undone.`)) {
      return;
    }
    this.deleting = true;
    clearTimeout(this.timer);
    const button = this.querySelector<HTMLButtonElement>(".delete-task");
    if (button) { button.disabled = true; }
    this.setMessage("Deleting task…");
    const back = this.back.href;
    try {
      await this.db.table("tasks").delete(task._key);
      this.task = undefined;
      this.drafts = {};
      goTo(back);
    } catch (error) {
      this.setMessage(`Could not delete task: ${String(error)}. Task and edits are kept.`, true);
    } finally {
      this.deleting = false;
      if (button) { button.disabled = false; }
    }
  };

  private get back() {
    const href = this.getAttribute("return-path") ||
      (this.task?.projectId ? `/projects/${encodeURIComponent(this.task.projectId)}` : "/");
    const key = pathKey(href.split("/")[2] ?? "");
    return { href, label: href.startsWith("/fragments/") ? "Fragment"
      : key ? this.projects.find((item) => item._key === key)?.title ?? "Project"
      : href === "/search" ? "Search" : "All tasks" };
  }

  private render() {
    const task = this.task;
    const project = this.projects.find((item) => item._key === task?.projectId);
    if (task && this.isConnected) { document.title = `${task.title} · Projects`; }
    this.commands.set(task ? [
      { id: "edit-title", label: "Edit title", group: "Task",
        run: () => this.querySelector<HTMLElement>("m-input[name=title]")?.focus() },
      { id: "edit-description", label: "Edit description", group: "Task",
        run: () => this.querySelector<HTMLElement>("m-textarea")?.focus() },
      { id: "status", label: `Mark ${task.status === "todo" ? "done" : "todo"}`, group: "Task",
        run: () => void this.status(task.status === "todo" ? "done" : "todo") },
      { id: "delete", label: "Delete task", group: "Task", run: () => void this.deleteTask() },
    ] : []);
    render(page({
      title: task?.title ?? (this.failed ? "Could not open task"
        : this.loaded ? "Task not found" : "Opening task…"),
      detail: true,
      back: this.back,
      context: task ? `Task · ${project?.title ??
        (task.projectId ? "Unavailable project" : "No project")}` : undefined,
      content: html`
        ${task ? taskForm({ task, onChange: this.change }) : ""}
        <p class="save-status" role="status"></p>
        ${this.failed ? html`<p>Your local data has not been changed.</p>
          <button type="button" class="button" data-variant="secondary"
            @click=${() => location.reload()}>Reload task</button>` : ""}
        ${task ? html`<section class="detail-section stack" data-gap="4" aria-label="Properties">
        <h2 class="detail-heading">Properties</h2>
        ${picker({ label: "Status", value: task.status,
          choices: [{ value: "todo", label: "Todo" }, { value: "done", label: "Done" }],
          onPick: (status) => {
            if (status === "todo" || status === "done") { void this.status(status); }
          } })}
        ${picker({ label: "Project", value: task.projectId ?? "",
          choices: [{ value: "", label: "No project" },
            ...(task.projectId && !this.projects.some((item) => item._key === task.projectId)
              ? [{ value: task.projectId, label: "Unavailable project" }] : []),
            ...this.projects.map((item) => ({ value: item._key, label: item.title }))],
          onPick: async (projectId) => {
            try {
              await this.db.table("tasks").set(task._key, { projectId });
              await this.load();
              const name = this.projects.find((item) => item._key === projectId)?.title;
              this.setMessage(`Project: ${name ?? "No project"}. Saved on this device.`);
            } catch (error) {
              this.render();
              this.setMessage(`Could not move task: ${String(error)}. Try again.`, true);
            }
          } })}
        </section><m-item-links task-key=${task._key}></m-item-links>
        <div class="detail-section"><button type="button" class="delete-task"
          @click=${() => void this.deleteTask()}>Delete task</button></div>` : ""}
        ${!task && this.loaded ? html`<m-empty-state title="$ projects --show"
              message="This task does not exist in this workspace."></m-empty-state>` : html``}`,
    }), this);
    // This status is updated without rerendering the focused text controls.
    this.setMessage(this.message ||
      (task ? "Text saves after a short pause. Status saves immediately." : ""), this.error);
  }
}
