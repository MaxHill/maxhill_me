import { MElement } from "@maxhill/web-component-utils";
import { html, render } from "lit-html";
import { createRef, "ref" as reference } from "lit-html/directives/ref.js";
import { repeat } from "lit-html/directives/repeat.js";
import { getDB, type DB, type Task } from "../db";
import { page } from "../parts/page";
import { taskForm, type TaskInput } from "../parts/task-form";
import { goTo, PageCommands } from "../page-commands";
import { playCompletionReward } from "@maxhill/button-sounds/reward";

export class MTasksPage extends MElement {
  static tagName = "m-tasks-page";
  static observedAttributes = ["project-key"];
  attributeChangedCallback() { if (this.db) { void this.load(); } }
  private db!: DB;
  private unsubscribe?: () => void;
  private tasks: Task[] = [];
  private dialog = createRef<HTMLDialogElement>();
  private commands = new PageCommands();
  private message = "";
  private busy = false;
  private loaded = false;

  async connectedCallback() {
    this.render();
    try {
      this.db = await getDB();
      if (!this.isConnected) { return; }
      this.unsubscribe = this.db.subscribe(() => void this.load());
      await this.load();
    } catch (error) {
      this.message = `Could not open tasks: ${String(error)}`;
      this.render();
    }
  }

  disconnectedCallback() {
    this.unsubscribe?.();
    this.commands.clear();
  }

  private async load() {
    const tasks: Task[] = [];
    for await (const task of this.db.table("tasks").index("byCreatedAt").query()) {
      const projectId = this.getAttribute("project-key");
      if (projectId ? task.projectId === projectId : !task.projectId) { tasks.push(task); }
    }
    if (!this.isConnected) { return; }
    this.tasks = tasks.sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt) || a._key.localeCompare(b._key));
    this.loaded = true;
    this.render();
  }

  private openDialog = () => {
    this.dialog.value?.querySelector("form")?.reset();
    // The shared combobox resets its value and clears selection separately.
    // Select through its public API so both the visible default and FormData agree.
    this.dialog.value?.querySelector<HTMLElement & { selectFirst(): void }>("m-combobox")
      ?.selectFirst();
    this.dialog.value?.showModal();
  };

  private create = async (input: TaskInput) => {
    if (this.busy || !input.title.trim()) { return; }
    this.busy = true;
    this.render();
    try {
      await this.db.table("tasks").set(crypto.randomUUID(), {
        ...input, createdAt: new Date().toISOString(),
        ...(this.getAttribute("project-key")
          ? { projectId: this.getAttribute("project-key")! } : {}),
      });
      if (input.status === "done") { playCompletionReward(); }
      this.dialog.value?.close();
      this.message = "Task created on this device.";
    } catch (error) {
      this.message = `Could not create task: ${String(error)}`;
    } finally {
      this.busy = false;
      this.render();
    }
  };

  private toggle = async (task: Task) => {
    try {
      await this.db.table("tasks").set(task._key, {
        status: task.status === "todo" ? "done" : "todo",
      });
      if (task.status === "todo") { playCompletionReward(); }
      this.message = `${task.title}: ${task.status === "todo" ? "done" : "todo"}.`;
    } catch (error) {
      this.message = `Could not change status: ${String(error)}`;
    }
    this.render();
  };

  private group(status: Task["status"]) {
    const tasks = this.tasks.filter((task) => task.status === status);
    const label = status === "todo" ? "Todo" : "Done";
    return html`<section class="task-group" aria-labelledby=${`group-${status}`}>
      <h2 id=${`group-${status}`}>${label}<span class="count">${tasks.length}</span></h2>
      ${tasks.length ? html`<ul class="task-list">
        ${repeat(tasks, (task) => task._key, (task) => html`
          <li class="task-row" data-status=${status}>
            <button type="button" class="icon-button task-status"
              aria-label=${`Mark ${task.title} ${status === "todo" ? "done" : "todo"}`}
              aria-pressed=${status === "done"} @click=${() => void this.toggle(task)}>
              <span aria-hidden="true">${status === "done" ? "✓" : "○"}</span>
            </button>
            <a class="task-link" href=${`/tasks/${task._key}`}>
              <span class="task-title">${task.title}</span>
              ${task.description
                ? html`<span class="task-description">${task.description}</span>` : ""}
            </a>
            <span class="task-state">${label}</span>
          </li>`)}
      </ul>` : html`<p class="group-empty">${status === "todo"
        ? "All clear. Add a task when you need one." : "Completed tasks will appear here."}</p>`}
    </section>`;
  }

  private render() {
    this.commands.set(this.loaded ? [
      { id: "new-task", label: "New task", group: "Tasks",
        keywords: "add create", run: this.openDialog },
      ...this.tasks.flatMap((task) => [
        { id: `open-${task._key}`, label: `Open ${task.title}`, group: "Tasks",
          keywords: "edit description",
          run: () => goTo(`/tasks/${task._key}`) },
        { id: `status-${task._key}`,
          label: `Mark ${task.title} ${task.status === "todo" ? "done" : "todo"}`,
          group: "Status", run: () => void this.toggle(task) },
      ]),
    ] : []);
    render(page({
      title: "Tasks",
      actions: this.loaded && this.tasks.length
        ? html`<button type="button" class="button" @click=${this.openDialog}>New task</button>`
        : html``,
      content: html`
        ${this.hasAttribute("project-key") ? "" : html`<nav class="workspace-nav">
          <a href="/projects">Projects</a><a href="/" aria-current="page">Global tasks</a></nav>`}
        <p class="save-status" role="status">${this.message}</p>
        ${!this.loaded ? html`<p>Opening tasks…</p>` : this.tasks.length
          ? html`${this.group("todo")}${this.group("done")}`
          : html`<m-empty-state title="$ projects --list"
              message="No tasks yet. Start with a title; add context when you need it.">
              <button slot="action" type="button" class="button"
                @click=${this.openDialog}>New task</button>
            </m-empty-state>`}
        <dialog class="dialog" aria-labelledby="new-task-title" ${reference(this.dialog)}>
          <h2 id="new-task-title">New task</h2>
          ${taskForm({ onSubmit: (input) => void this.create(input), busy: this.busy,
            onCancel: () => this.dialog.value?.close() })}
        </dialog>`,
    }), this);
  }
}
