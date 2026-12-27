import { MElement } from "@maxhill/web-component-utils";
import { html, render } from "lit-html";
import { getDB, type Project } from "../db";
import { ordered } from "../order";

export class MWorkspaceNav extends MElement {
  static tagName = "m-workspace-nav";
  static observedAttributes = ["path", "project-key"];
  private projects: Project[] = [];
  private unsubscribe?: () => void;
  private version = 0;

  attributeChangedCallback() { this.render(); }
  async connectedCallback() {
    this.render();
    try {
      const db = await getDB();
      if (!this.isConnected) { return; }
      const load = async () => {
        const version = ++this.version;
        const projects: Project[] = [];
        for await (const project of db.table("projects").index("byCreatedAt").query()) {
          projects.push(project);
        }
        if (!this.isConnected || version !== this.version) { return; }
        this.projects = ordered(projects, "projects");
        this.render();
      };
      this.unsubscribe = db.subscribe(() => { void load().catch(() => {}); });
      await load();
    } catch { /* Pages report database failures; navigation remains usable. */ }
  }

  disconnectedCallback() { this.unsubscribe?.(); this.version++; }

  private render() {
    const path = this.getAttribute("path") ?? "/";
    const key = this.getAttribute("project-key");
    render(html`<nav class="workspace-rail" aria-label="Workspace">
      <div class="workspace-tabs">
        <a href="/projects" aria-current=${path === "/projects" ? "page" : "false"}
          class=${key ? "parent-location" : ""}>Projects</a>
        <a href="/" aria-current=${path === "/" ? "page" : "false"}>All tasks</a>
        <a href="/fragments" aria-current=${path === "/fragments" ? "page" : "false"}>Fragments</a>
      </div>
      ${this.projects.length ? html`<div class="rail-projects">
        <p class="rail-label">Your projects</p>
        <div class="rail-project-list">${this.projects.map((project) => html`
          <a href=${`/projects/${encodeURIComponent(project._key)}`}
            aria-current=${key === project._key ? "location" : "false"}>
            <span>${project.title}</span></a>`)}</div>
      </div>` : ""}
      <button class="button mobile-add" type="button" data-quick-add>+ Add</button>
    </nav>`, this);
  }
}
