import { MElement } from "@maxhill/web-component-utils";
import type { MInput } from "@maxhill/components/m-input";
import type { MTextarea } from "@maxhill/components/m-textarea";
import { html, render } from "lit-html";
import { repeat } from "lit-html/directives/repeat.js";
import { getDB, type DB, type Project } from "../db";
import { page, projectMark } from "../parts/page";
import { listHeading, reorder } from "../parts/reorder";
import { projectSummary, type ProjectSummary } from "../project-summary";
import { goTo, PageCommands } from "../page-commands";

/** Project metadata is independent of the items it groups. */
export class MProjectsPage extends MElement {
  static tagName = "m-projects-page";
  static observedAttributes = ["project-key", "view"];
  private db!: DB;
  private projects: Project[] = [];
  private counts: ProjectSummary["counts"] = new Map();
  private unsubscribe?: () => void;
  private commands = new PageCommands();
  private message = "";
  private loaded = false;
  private creating = false;
  private adding = false;
  private failed = false;
  private error = false;
  private loadVersion = 0;
  attributeChangedCallback() { if (this.db) { this.render(); } }
  async connectedCallback() {
    this.render();
    try {
      this.db = await getDB();
      if (!this.isConnected) { return; }
      this.unsubscribe = this.db.subscribe(() => void this.load());
      await this.load();
    } catch (error) {
      this.failed = this.error = true;
      this.message = `Could not open projects: ${String(error)}`;
      this.render();
    }
  }
  disconnectedCallback() { this.unsubscribe?.(); this.commands.clear(); }
  private async load() {
    const version = ++this.loadVersion;
    const { projects, counts } = await projectSummary(this.db);
    if (!this.isConnected || version !== this.loadVersion) { return; }
    this.counts = counts;
    this.projects = projects;
    this.loaded = true;
    this.render();
  }
  private create = async (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    const input = form.querySelector<MInput>("m-input")!;
    const title = String(input.value ?? "").trim();
    input.setCustomValidity(title ? "" : "Enter a project title.");
    if (!form.reportValidity()) { return; }
    if (this.creating) { return; }
    this.creating = true;
    this.error = false;
    this.message = "Creating project on this device…";
    this.render();
    const key = crypto.randomUUID();
    try {
      await this.db.table("projects").set(key, { title,
        description: String(data.get("description")), createdAt: new Date().toISOString() });
      goTo(`/projects/${key}`);
    } catch (error) {
      this.error = true;
      this.message = `Could not create project: ${String(error)}. Your draft is kept here.`;
    } finally {
      this.creating = false;
      if (this.isConnected) { this.render(); }
    }
  };
  private edit = async (project: Project, field: "title" | "description", event: Event) => {
    const input = event.target as MInput | MTextarea;
    const text = String(input.value ?? "");
    const value = field === "title" ? text.trim() : text;
    if (field === "title" && !value) {
      input.setCustomValidity("Enter a project title.");
      this.error = true;
      this.message = "A title is required. The previous title is retained.";
      this.render(); return;
    }
    this.error = false;
    this.message = "Saving project on this device…";
    this.render();
    try {
      await this.db.table("projects").set(project._key, { [field]: value });
      this.message = "Project saved on this device. Changes sync when connected.";
    } catch (error) {
      this.error = true;
      this.message = `Could not save project: ${String(error)}. Edit again to retry.`;
    }
    this.render();
  };

  private openCreate = () => {
    this.adding = true;
    this.render();
    this.querySelector("#new-project-form")?.scrollIntoView({ block: "nearest" });
    this.querySelector<MInput>(".project-form m-input")?.focus();
  };

  private form(project?: Project) {
    const description = html`<m-textarea class="field" label="Project description (optional)"
      name="description" rows="3" .value=${project?.description ?? ""}
        @change=${(event: Event) => project && void this.edit(project, "description", event)}
      ></m-textarea>`;
    return html`<form class="project-form stack" data-gap="3" aria-label=${project
      ? "Edit project" : "New project"}
      @submit=${(event: SubmitEvent) => {
        if (!project) { void this.create(event); return; }
        event.preventDefault();
        (event.currentTarget as HTMLFormElement).querySelector("m-input")
          ?.dispatchEvent(new Event("change", { bubbles: true }));
      }}>
      <m-input class="field" label="Project title (required)"
        name="title" required .value=${project?.title ?? ""} autocomplete="off"
          @input=${(event: Event) => (event.target as MInput).setCustomValidity("")}
          @change=${(event: Event) => project && void this.edit(project, "title", event)}>
      </m-input>
      ${project ? description : html`<details class="disclosure">
        <summary>Add description</summary>${description}</details>`}
      ${project ? "" : html`<div class="form-actions">
        <button type="submit" class="button" ?disabled=${this.creating}>
          ${this.creating ? "Creating…" : "Create project"}</button>
        ${this.projects.length ? html`<button type="button" class="button" data-variant="secondary"
          data-close-project
          ?disabled=${this.creating} @click=${() => {
            this.adding = false; this.render();
            this.querySelector<HTMLButtonElement>("[data-new-project]")?.focus();
          }}>Close</button>` : ""}
      </div>`}
    </form>`;
  }

  private render() {
    const key = this.getAttribute("project-key");
    const view = this.getAttribute("view") ?? "tasks";
    const base = `/projects/${encodeURIComponent(key ?? "")}`;
    const project = this.projects.find((item) => item._key === key);
    const counts = this.counts.get(key ?? "");
    if (project && this.isConnected) { document.title = `${project.title} · Projects`; }
    this.commands.set([
      ...(!key && this.loaded ? [{ id: "new-project", label: "New project", group: "Projects",
        run: this.openCreate }] : []),
      ...this.projects.map((item) => ({ id: item._key, label: `Open ${item.title}`,
        group: "Projects", run: () => goTo(`/projects/${item._key}`) })),
    ]);
    render(page({ title: key ? project?.title ?? (this.loaded ? "Project not found"
      : "Opening project…") : "Projects",
      ...(key ? { back: { href: "/projects", label: "Projects" } } : {}),
      actions: !key && this.loaded && this.projects.length ? html`<button type="button"
        class="button" data-new-project ?hidden=${this.adding} aria-expanded=${this.adding}
        aria-controls="new-project-form" @click=${this.openCreate}>New project</button>` : html``,
      content: html`
        <p class="save-status" role="status" data-error=${this.error}>${this.message}</p>
        ${this.failed ? html`<p>Your local data has not been changed.</p>
          <button type="button" class="button" data-variant="secondary"
            @click=${() => location.reload()}>Reload projects</button>`
          : !this.loaded ? html`<p role="status">Opening projects…</p>` : key ? project ? html`
          <nav class="project-tabs" aria-label="Project views">
            <a href=${base} aria-current=${view === "tasks" ? "page" : "false"}>Tasks
              <small aria-hidden="true">${counts && counts.total - counts.done}</small></a>
            <a href=${`${base}/fragments`} aria-current=${view === "fragments" ? "page" : "false"}>
              Fragments <small aria-hidden="true">${counts?.fragments}</small></a>
            <a href=${`${base}/details`} aria-current=${view === "details" ? "page" : "false"}>
              Details</a>
          </nav>
          ${view === "details" ? this.form(project) : view === "fragments"
            ? html`<m-fragments-page project-key=${project._key}></m-fragments-page>`
            : html`<m-tasks-page project-key=${project._key}></m-tasks-page>`}`
          : html`<m-empty-state title="$ projects --show"
              message="This project does not exist in this workspace."></m-empty-state>`
          : html`
            <div class="project-overview" ?hidden=${this.adding}>
            ${this.projects.length ? listHeading("projects", "Overview", this.projects.length) : ""}
            <m-reorder-list><ul class="project-list">
            ${repeat(this.projects, (item) => item._key, (item) => {
              const count = this.counts.get(item._key)!;
              return html`<li><a href=${`/projects/${item._key}`}>
                ${projectMark(item._key)}
                <div class="project-copy"><strong>${item.title}</strong>
                  ${item.description ? html`<span>${item.description}</span>` : ""}
                  ${count.next ? html`<span class="project-next">Next: ${count.next}</span>` : ""}
                  <span>${count.total - count.done} open · ${count.fragments}
                    ${count.fragments === 1 ? "fragment" : "fragments"}</span></div>
                ${count.total ? html`<div class="project-progress">
                  <span>${count.done} / ${count.total} done</span>
                  <progress max=${count.total} value=${count.done}
                    aria-label=${`${item.title} completed tasks`}></progress></div>` : ""}
                <span class="project-arrow" aria-hidden="true">↗</span>
              </a>${reorder({ db: this.db, table: "projects", rows: this.projects,
                visible: this.projects, row: item, label: item.title, result: (message, error) => {
                  this.message = message; this.error = error; this.render();
                } })}</li>`;
            })}</ul></m-reorder-list></div>
            ${this.projects.length ? "" : html`<m-empty-state title="$ projects --list"
              message="Keep related tasks together. Create a project, or start with a task.">
            </m-empty-state>`}
            <section id="new-project-form" class="project-details" aria-label="New project"
              ?hidden=${this.projects.length > 0 && !this.adding}><h2>New project</h2>
              ${this.form()}</section>`}
      `,
    }), this);
  }
}
