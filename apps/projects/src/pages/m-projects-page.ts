import { MElement } from "@maxhill/web-component-utils";
import { html, render } from "lit-html";
import { getDB, type DB, type Project } from "../db";
import { page } from "../parts/page";
import { goTo, PageCommands } from "../page-commands";

/** Project metadata is independent of its content; tasks currently carry the association. */
export class MProjectsPage extends MElement {
  static tagName = "m-projects-page";
  static observedAttributes = ["project-key"];
  private db!: DB;
  private projects: Project[] = [];
  private unsubscribe?: () => void;
  private commands = new PageCommands();
  private message = "";
  private loaded = false;
  private creating = false;
  private loadVersion = 0;
  attributeChangedCallback() { if (this.db) { void this.load(); } }
  async connectedCallback() {
    try {
      this.db = await getDB();
      if (!this.isConnected) { return; }
      this.unsubscribe = this.db.subscribe(() => void this.load());
      await this.load();
    } catch (error) { this.message = String(error); this.render(); }
  }
  disconnectedCallback() { this.unsubscribe?.(); this.commands.clear(); }
  private async load() {
    const version = ++this.loadVersion;
    const projects: Project[] = [];
    for await (const project of this.db.table("projects").index("byCreatedAt").query()) {
      projects.push(project);
    }
    if (!this.isConnected || version !== this.loadVersion) { return; }
    this.projects = projects;
    this.loaded = true;
    this.render();
  }
  private create = async (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const data = new FormData(form);
    const title = String(data.get("title")).trim();
    if (!title) { form.querySelector<HTMLInputElement>("input")!.focus(); return; }
    if (this.creating) { return; }
    this.creating = true;
    const button = form.querySelector<HTMLButtonElement>("button")!;
    button.disabled = true;
    const key = crypto.randomUUID();
    try {
      await this.db.table("projects").set(key, { title,
        description: String(data.get("description")), createdAt: new Date().toISOString() });
      goTo(`/projects/${key}`);
    } catch (error) { this.message = String(error); this.render(); }
    finally { this.creating = false; button.disabled = false; }
  };
  private edit = async (project: Project, field: "title" | "description", event: Event) => {
    const input = event.target as HTMLInputElement;
    const value = field === "title" ? input.value.trim() : input.value;
    if (field === "title" && !value) {
      this.message = "A title is required. The previous title is retained.";
      this.render(); return;
    }
    try {
      await this.db.table("projects").set(project._key, { [field]: value });
      this.message = "Project saved on this device.";
    } catch (error) { this.message = String(error); }
    this.render();
  };
  private render() {
    const key = this.getAttribute("project-key");
    const project = this.projects.find((item) => item._key === key);
    this.commands.set([
      { id: "global", label: "Global tasks", group: "Pages", run: () => goTo("/") },
      { id: "projects", label: "All projects", group: "Pages", run: () => goTo("/projects") },
      ...this.projects.map((item) => ({ id: item._key, label: `Open ${item.title}`,
        group: "Projects", run: () => goTo(`/projects/${item._key}`) })),
    ]);
    render(page({ title: key ? project?.title ?? "Project not found" : "Projects",
      content: html`
        <nav class="workspace-nav"><a href="/projects" aria-current="page">Projects</a>
          <a href="/">Global tasks</a></nav>
        <p role="status">${this.message}</p>
        ${key ? project ? html`
          <section class="project-details">
            <label class="field">Project title (required)<input required .value=${project.title}
              @change=${(event: Event) => void this.edit(project, "title", event)}></label>
            <label class="field">Project description (optional)
              <textarea rows="3" .value=${project.description}
                @change=${(event: Event) => void this.edit(project, "description", event)}
              ></textarea>
            </label>
          </section>
          <m-tasks-page project-key=${project._key}></m-tasks-page>`
          : html`<p>${this.loaded
            ? "This project does not exist in this workspace." : "Opening…"}</p>`
          : html`
            <ul class="project-list">${this.projects.map((item) => html`<li>
              <a href=${`/projects/${item._key}`}><strong>${item.title}</strong>
                <span>${item.description}</span></a></li>`)}</ul>
            ${this.projects.length ? "" : html`<m-empty-state title="$ projects --list"
              message="No projects yet. Give your work a place to grow."></m-empty-state>`}
            <section class="project-details"><h2>New project</h2>
              <form class="stack" data-gap="4" @submit=${this.create}>
                <label class="field">Project title (required)<input name="title" required></label>
                <label class="field">Project description (optional)
                  <textarea name="description" rows="3"></textarea></label>
                <button class="button">Create project</button>
              </form>
            </section>`}
      `,
    }), this);
  }
}
