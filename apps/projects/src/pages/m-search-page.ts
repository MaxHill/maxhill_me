import { MElement } from "@maxhill/web-component-utils";
import type { MInput } from "@maxhill/components/m-input";
import { html, render } from "lit-html";
import { live } from "lit-html/directives/live.js";
import { getDB, type DB, type Fragment, type Project, type Task } from "../db";
import { itemPath, page } from "../parts/page";

export class MSearchPage extends MElement {
  static tagName = "m-search-page";
  private projects: Project[] = [];
  private tasks: Task[] = [];
  private fragments: Fragment[] = [];
  private query = "";
  private includeHistory = false;
  private loaded = false;
  private failed = false;
  private version = 0;
  private unsubscribe?: () => void;

  async connectedCallback() {
    this.render();
    try {
      const db = await getDB();
      if (!this.isConnected) { return; }
      this.unsubscribe = db.subscribe(() => void this.load(db));
      await this.load(db);
    } catch { this.failed = true; if (this.isConnected) { this.render(); } }
  }

  disconnectedCallback() { this.unsubscribe?.(); this.version++; }

  private async load(db: DB) {
    const version = ++this.version;
    try {
      const projects: Project[] = [], tasks: Task[] = [], fragments: Fragment[] = [];
      for await (const row of db.table("projects").index("byCreatedAt").query()) {
        projects.push(row);
      }
      for await (const row of db.table("tasks").index("byCreatedAt").query()) { tasks.push(row); }
      for await (const row of db.table("fragments").index("byCreatedAt").query()) {
        fragments.push(row);
      }
      if (!this.isConnected || version !== this.version) { return; }
      this.projects = projects; this.tasks = tasks.reverse(); this.fragments = fragments.reverse();
      this.loaded = true;
      this.failed = false;
    } catch {
      if (!this.isConnected || version !== this.version) { return; }
      this.failed = true;
    }
    this.render();
  }

  private render() {
    const query = this.query.trim().toLocaleLowerCase();
    const matches = (text: string) => text.toLocaleLowerCase().includes(query);
    const name = (key?: string) => this.projects.find((project) => project._key === key)?.title ??
      (key ? "Unavailable project" : "No project");
    const results = !query ? [] : [
      ...this.projects.filter((project) => matches(`${project.title} ${project.description}`))
        .map((project) => ({ url: `/projects/${encodeURIComponent(project._key)}`,
          label: project.title, context: "Project", item: false })),
      ...this.tasks.filter((task) => (this.includeHistory || task.status !== "done") &&
          matches(`${task.title} ${task.description}`))
        .map((task) => ({ url: itemPath("tasks", task._key, "/search"), label: task.title,
          context: `Task · ${name(task.projectId)}${task.status === "done" ? " · Completed" : ""}`,
          item: true })),
      ...this.fragments.filter((fragment) =>
        (this.includeHistory || !fragment.archived) && matches(fragment.text))
        .map((fragment) => ({ url: itemPath("fragments", fragment._key, "/search"),
          label: fragment.text, item: true,
          context: `Fragment · ${name(fragment.projectId)}` +
            (fragment.archived ? " · Archived" : "") })),
    ];
    render(page({ title: "Search", content: html`
      <div class="stack" data-gap="3">
        <m-input class="field" label="Search workspace" type="search" .value=${live(this.query)}
          placeholder="Projects, tasks, fragments" @input=${(event: Event) => {
            this.query = String((event.target as MInput).value ?? "");
            this.render();
          }}></m-input>
        <label class="history-filter"><input type="checkbox" .checked=${this.includeHistory}
          @change=${(event: Event) => {
            this.includeHistory = (event.target as HTMLInputElement).checked; this.render();
          }}> Include completed and archived</label>
        ${this.failed ? html`<p class="empty-copy" role="status">
          Search could not open this workspace.</p>`
          : !this.loaded ? html`<p class="empty-copy" role="status">Opening workspace…</p>`
          : !results.length ? html`<p class="empty-copy" role="status">
            ${query ? "No matches. Try another word."
            : "Find a project, task or fragment by its name or text."}</p>` : html`
          <ul class="fragment-list">${results.map((result) => html`<li class="fragment-row">
            <a class="fragment-link" ?data-item=${result.item} href=${result.url}>
              <span class="fragment-preview">${result.label}</span>
              <span class="fragment-meta">${result.context}</span>
            </a></li>`)}</ul>`}
      </div>` }), this);
  }
}
