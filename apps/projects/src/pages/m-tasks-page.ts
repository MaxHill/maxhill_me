import { MElement } from "@maxhill/web-component-utils";
import { MReorderList } from "@maxhill/components/m-reorder-list";
import { pixelBurst } from "@maxhill/web-component-utils/pixel-burst";
import { html, svg, render } from "lit-html";
import { repeat } from "lit-html/directives/repeat.js";
import { getDB, type DB, type Task, type Project } from "../db";
import { itemPath, page, projectLink } from "../parts/page";
import { tenantInPath } from "../../../shared/tenant-data";
import { listHeading, reorder } from "../parts/reorder";
import { offerUndo } from "../parts/notice";
import { ordered } from "../order";
import { goTo, PageCommands } from "../page-commands";
import { playCompletionReward } from "@maxhill/button-sounds/reward";

export class MTasksPage extends MElement {
  static tagName = "m-tasks-page";
  static observedAttributes = ["project-key"];
  attributeChangedCallback() { if (this.db) { void this.load(); } }
  private db!: DB;
  private unsubscribe?: () => void;
  private tasks: Task[] = [];
  private projects: Project[] = [];
  private commands = new PageCommands();
  private message = "";
  private loaded = false;
  private failed = false;
  private showCompleted = false;
  private loadVersion = 0;
  private completing = new Set<string>();
  private completionTimer?: number;

  async connectedCallback() {
    this.render();
    try {
      this.db = await getDB();
      if (!this.isConnected) { return; }
      this.unsubscribe = this.db.subscribe((event) => void this.load(event.source === "local"));
      await this.load();
    } catch (error) {
      this.failed = true;
      this.message = `Could not open tasks: ${String(error)}`;
      this.render();
    }
  }

  disconnectedCallback() {
    this.unsubscribe?.();
    this.commands.clear();
    clearTimeout(this.completionTimer);
  }

  private async load(local = false) {
    const version = ++this.loadVersion;
    const projectId = this.getAttribute("project-key");
    const tasks: Task[] = [];
    for await (const task of this.db.table("tasks").index("byCreatedAt").query()) {
      if (!projectId || task.projectId === projectId) { tasks.push(task); }
    }
    const projects: Project[] = [];
    for await (const project of this.db.table("projects").index("byCreatedAt").query()) {
      projects.push(project);
    }
    if (!this.isConnected || version !== this.loadVersion) { return; }
    const previous = new Map(this.tasks.map((task) => [task._key, task]));
    const current = new Map(tasks.map((task) => [task._key, task]));
    const changed = local && this.loaded ? [...new Set([...previous.keys(), ...current.keys()])]
      .filter((key) => previous.get(key)?.status !== current.get(key)?.status) : [];
    const completed = changed.filter((key) => previous.get(key)?.status === "todo"
      && current.get(key)?.status === "done");
    for (const key of completed) { this.completing.add(key); }
    for (const key of this.completing) {
      if (current.get(key)?.status !== "done") { this.completing.delete(key); }
    }
    if (completed.length) {
      clearTimeout(this.completionTimer);
      this.completionTimer = window.setTimeout(() => {
        const keys = [...this.completing];
        this.completing.clear();
        this.renderChange(keys);
      }, 2000);
    }
    this.projects = projects;
    this.tasks = ordered(tasks, "tasks", projectId);
    this.loaded = true;
    this.renderChange(changed);
  }

  private renderChange(keys: string[]) {
    const focused = this.querySelector(".task-status:focus");
    const row = focused?.closest("li");
    const siblings = row?.parentElement ? [...row.parentElement.children] : [];
    const index = row ? siblings.indexOf(row) : -1;
    const neighbors = [...siblings.slice(index + 1), ...siblings.slice(0, index).reverse()];
    MReorderList.transition(this, () => this.render(), keys);
    if (focused && (!focused.isConnected || (row && keys.includes(row.dataset["key"]!)
      && focused.getAttribute("aria-pressed") === "true"))) {
      const next = neighbors.filter((neighbor) => neighbor.isConnected)
        .map((neighbor) => neighbor.querySelector<HTMLElement>(
          '.task-status[aria-pressed="false"]'))
        .find(Boolean);
      (next || this.querySelector<HTMLElement>(".completed-tasks > button")
        || this.querySelector<HTMLElement>('.task-status[aria-pressed="false"]'))?.focus();
    }
  }

  private toggle = async (task: Task) => {
    const origin = this.querySelector(`[data-key="${CSS.escape(task._key)}"] .task-status`)
      ?.getBoundingClientRect();
    try {
      const status = task.status === "todo" ? "done" : "todo";
      await this.db.table("tasks").set(task._key, { status });
      if (task.status === "todo") {
        playCompletionReward();
        if (origin && this.isConnected) { pixelBurst(origin); }
      }
      this.message = "";
      offerUndo(this, this.db, { ...task, status });
    } catch (error) {
      this.message = `Could not change status: ${String(error)}`;
    }
    this.render();
  };

  private group(status: Task["status"]) {
    const tasks = this.tasks.filter((task) =>
      (this.completing.has(task._key) ? "todo" : task.status) === status);
    const label = status === "todo" ? "To do" : "Completed";
    return html`<section class="task-group" aria-labelledby=${`group-${status}`}>
      ${listHeading(status, label, tasks.length)}
      ${tasks.length ? html`<m-reorder-list motion="crt"><ul class="task-list">
        ${repeat(tasks, (task) => task._key, (task) => html`
          <li class="task-row" data-key=${task._key} data-status=${task.status}>
            <button type="button" class="icon-button task-status"
              aria-label=${`Mark ${task.title} ${task.status === "todo" ? "done" : "todo"}`}
              aria-pressed=${task.status === "done"} @click=${() => void this.toggle(task)}>
              ${svg`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
                stroke-width="1.5" aria-hidden="true">
                ${task.status === "done" ? svg`<path d="m5 12 4 4L19 6"/>`
                  : svg`<circle cx="12" cy="12" r="9"/>`}
              </svg>`}
            </button>
            <a class="task-link" data-item href=${this.href(task)}>
              <span class="task-title">${task.title}</span>
              ${task.description
                ? html`<span class="task-description">${task.description}</span>` : ""}
            </a>
            ${this.hasAttribute("project-key") ? ""
              : projectLink(this.projects, task.projectId, "tasks")}
            ${reorder({ db: this.db, table: "tasks", projectId: this.getAttribute("project-key"),
              rows: this.tasks, visible: tasks, row: task, label: task.title,
              result: (message) => { this.message = message; this.render(); } })}
          </li>`)}
      </ul></m-reorder-list>` : html`<m-empty-state title="$ tasks --list"
        message=${status === "todo"
        ? "All clear. Add a task when you need one." : "Completed tasks will appear here."}>
      </m-empty-state>`}
    </section>`;
  }

  private href(task: Task) {
    const project = this.getAttribute("project-key");
    const from = project ? `/projects/${encodeURIComponent(project)}` : "/";
    return itemPath("tasks", task._key, from);
  }

  private render() {
    const visibleTasks = this.tasks.filter((task) => this.showCompleted || task.status !== "done"
      || this.completing.has(task._key));
    const completed = this.tasks.filter((task) => task.status === "done"
      && !this.completing.has(task._key));
    this.commands.set(this.loaded ? visibleTasks.flatMap((task) => [
        { id: `open-${task._key}`, label: `Open ${task.title}`, group: "Tasks",
          keywords: "edit description",
          run: () => goTo(this.href(task)) },
        { id: `status-${task._key}`,
          label: `Mark ${task.title} ${task.status === "todo" ? "done" : "todo"}`,
          group: "Status", run: () => void this.toggle(task) },
    ]) : []);
    const content = html`
        <div class="inline-capture"></div>
        <p class="save-status" role="status" data-error=${this.failed
          || this.message.startsWith("Could not")}>${this.message}</p>
        ${this.failed ? html`<p>Your local data has not been changed.</p>
          <button type="button" class="button" data-variant="secondary"
            @click=${() => location.reload()}>Reload tasks</button>`
          : !this.loaded ? html`<p role="status">Opening tasks…</p>` : this.tasks.length
          ? html`${this.group("todo")}${completed.length
              ? html`<div class="completed-tasks">
                  <button type="button" class="quiet-action" aria-expanded=${this.showCompleted}
                    @click=${() => { this.showCompleted = !this.showCompleted; this.render(); }}>
                    ${this.showCompleted ? "Hide" : "Show"} completed
                    <span class="count">${completed.length}</span></button>
                  ${this.showCompleted ? this.group("done") : ""}</div>` : ""}`
          : html`<p class="empty-copy">No tasks yet.</p>
            ${tenantInPath() ? "" : html`<p class="empty-copy">Saved in this browser only.</p>`}`}`;
    render(this.hasAttribute("project-key") ? html`<section class="project-tasks"
      aria-label="Project tasks">${content}</section>`
      : page({ title: "All tasks", content }), this);
  }
}
