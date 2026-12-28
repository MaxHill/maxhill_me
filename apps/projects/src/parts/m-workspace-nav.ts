import { MElement } from "@maxhill/web-component-utils";
import { html, render } from "lit-html";
import { getDB } from "../db";
import { projectSummary, type ProjectSummary } from "../project-summary";
import { signal } from "./fragment-help";
import { projectMark } from "./page";

export class MWorkspaceNav extends MElement {
  static tagName = "m-workspace-nav";
  static observedAttributes = ["path", "project-key"];
  private summary?: ProjectSummary;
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
        const summary = await projectSummary(db);
        if (!this.isConnected || version !== this.version) { return; }
        this.summary = summary;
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
    const summary = this.summary;
    render(html`<nav class="workspace-rail" aria-label="Workspace">
      <div class="workspace-tabs">
        <a href="/" aria-current=${path === "/" ? "page" : "false"}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 6l2 2 4-5M12 6h9M3 16l2 2 4-5M12 16h9"/></svg>
          All tasks<small aria-hidden="true">${summary?.open}</small></a>
        <a href="/projects" aria-current=${path === "/projects" ? "page" : "false"}
          class=${key ? "parent-location" : ""}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 5h8l2 3h10v12H2z"/></svg>
          Projects<small aria-hidden="true">${summary?.projects.length}</small></a>
        <a href="/fragments" aria-current=${path === "/fragments" ? "page" : "false"}>
          ${signal}Fragments<small aria-hidden="true">${summary?.fragments}</small></a>
      </div>
      ${summary?.projects.length ? html`<div class="rail-projects">
        <p class="rail-label">Your projects</p>
        <div class="rail-project-list">${summary.projects.map((project) => {
          const count = summary.counts.get(project._key)!;
          return html`<a href=${`/projects/${encodeURIComponent(project._key)}`}
            aria-current=${key === project._key ? "location" : "false"}>
            ${projectMark(project._key)}<span>${project.title}</span>
            <small aria-hidden="true">${count.total - count.done}</small></a>`;
        })}</div>
      </div>` : ""}
      <button class="button mobile-add" type="button" data-quick-add>+ Add</button>
    </nav>`, this);
  }
}
