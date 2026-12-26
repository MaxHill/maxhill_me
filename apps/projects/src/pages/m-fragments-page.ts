import { MElement } from "@maxhill/web-component-utils";
import { html, render } from "lit-html";
import { repeat } from "lit-html/directives/repeat.js";
import { live } from "lit-html/directives/live.js";
import { getDB, type DB, type Fragment, type Project } from "../db";
import { page } from "../parts/page";

export class MFragmentsPage extends MElement {
  static tagName = "m-fragments-page";
  static observedAttributes = ["project-key"];
  private db?: DB;
  private fragments: Fragment[] = [];
  private projects: Project[] = [];
  private unsubscribe?: () => void;
  private version = 0;
  private loaded = false;
  private failed = false;
  private busy = false;
  private message = "";
  private search = "";
  private archive = "active";
  private projectFilter = "all";
  private draft = "";
  private draftProject = "";
  private edits = new Map<string, { text: string; projectId: string }>();

  attributeChangedCallback() {
    if (!this.draft) { this.draftProject = this.getAttribute("project-key") ?? ""; }
    if (this.db) { void this.load(); }
  }
  async connectedCallback() {
    this.draftProject = this.getAttribute("project-key") ?? "";
    this.render();
    try {
      this.db = await getDB();
      if (!this.isConnected) { return; }
      this.unsubscribe = this.db.subscribe(() => void this.load());
      await this.load();
    } catch (error) {
      this.failed = true;
      this.message = `Could not open fragments: ${String(error)}`;
      this.render();
    }
  }
  disconnectedCallback() { this.unsubscribe?.(); this.version++; }

  private async load() {
    const version = ++this.version;
    const fragments: Fragment[] = [];
    const projects: Project[] = [];
    for await (const fragment of this.db!.table("fragments").index("byCreatedAt").query()) {
      fragments.push(fragment);
    }
    for await (const project of this.db!.table("projects").index("byCreatedAt").query()) {
      projects.push(project);
    }
    if (!this.isConnected || version !== this.version) { return; }
    this.fragments = fragments.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    this.projects = projects.sort((a, b) => a.title.localeCompare(b.title));
    this.loaded = true;
    this.render();
  }

  private async create(event: SubmitEvent) {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const input = form.querySelector<HTMLTextAreaElement>("textarea")!;
    input.setCustomValidity(this.draft.trim() ? "" : "Enter fragment text.");
    if (!form.reportValidity() || this.busy || !this.db) { return; }
    const text = this.draft.trim();
    this.busy = true;
    try {
      await this.db.table("fragments").set(crypto.randomUUID(), {
        text, projectId: this.draftProject, archived: false, createdAt: new Date().toISOString(),
      });
      this.draft = "";
      this.message = "Fragment added on this device. Changes sync when connected.";
    } catch (error) {
      this.message = `Could not add fragment: ${String(error)}. Your draft is kept.`;
    }
    finally { this.busy = false; if (this.isConnected) { this.render(); } }
  }

  private async save(fragment: Fragment, event: SubmitEvent) {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const edit = this.edits.get(fragment._key);
    if (!edit || !this.db) { return; }
    const input = form.querySelector<HTMLTextAreaElement>("textarea")!;
    input.setCustomValidity(edit.text.trim() ? "" : "Enter fragment text.");
    if (!form.reportValidity()) { return; }
    try {
      await this.db.table("fragments").set(fragment._key,
        { text: edit.text.trim(), projectId: edit.projectId });
      this.edits.delete(fragment._key);
      this.message = "Fragment saved on this device. Changes sync when connected.";
    } catch (error) {
      this.message = `Could not save fragment: ${String(error)}. Your edit is kept.`;
    }
    this.render();
  }

  private async archiveFragment(fragment: Fragment) {
    if (!this.db) { return; }
    try {
      await this.db.table("fragments").set(fragment._key, { archived: !fragment.archived });
      this.edits.delete(fragment._key);
      this.message = fragment.archived ? "Fragment restored." : "Fragment archived.";
    } catch (error) { this.message = `Could not change fragment: ${String(error)}.`; }
    this.render();
  }

  private projectOptions(value: string) {
    return html`<option value="" ?selected=${value === ""}>No project</option>
      ${value && value !== "all" && !this.projects.some((project) => project._key === value)
        ? html`<option value=${value} selected>Unavailable project</option>` : ""}
      ${this.projects.map((project) => html`
        <option value=${project._key} ?selected=${value === project._key}>
          ${project.title}</option>`)}`;
  }

  private row(fragment: Fragment) {
    const edit = this.edits.get(fragment._key);
    const project = this.projects.find((item) => item._key === fragment.projectId);
    return html`<li class="fragment-row" data-keywords=${fragment.text}>
      ${edit ? html`<form class="stack" data-gap="3" @submit=${(event: SubmitEvent) =>
        void this.save(fragment, event)}>
        <label class="field">Fragment text<textarea required rows="3" .value=${edit.text}
          @input=${(event: Event) => { const input = event.target as HTMLTextAreaElement;
            input.setCustomValidity(""); edit.text = input.value; }}></textarea></label>
        <label class="field">Project<select .value=${edit.projectId}
          @change=${(event: Event) => { edit.projectId =
            (event.target as HTMLSelectElement).value; }}>
          ${this.projectOptions(edit.projectId)}</select></label>
        <div class="form-actions"><button class="button" type="submit">Save</button>
          <button class="button" data-variant="secondary" type="button" @click=${() => {
            this.edits.delete(fragment._key); this.render(); }}>Cancel</button></div>
      </form>` : html`<p class="fragment-text">${fragment.text}</p>
        <p class="fragment-meta">${project?.title ??
          (fragment.projectId ? "Unavailable project" : "No project")}
          ${fragment.archived ? " · Archived" : ""}</p>
        <div class="fragment-actions"><button class="quiet-action"
          type="button" @click=${() => { this.edits.set(fragment._key,
            { text: fragment.text, projectId: fragment.projectId ?? "" }); this.render(); }}>
          Edit</button><button class="quiet-action" type="button"
          @click=${() => void this.archiveFragment(fragment)}>${fragment.archived
            ? "Restore" : "Archive"}</button></div>`}
    </li>`;
  }

  private render() {
    const projectKey = this.getAttribute("project-key");
    const fragments = this.fragments.filter((fragment) =>
      (!projectKey || fragment.projectId === projectKey) &&
      (this.archive === "all" || fragment.archived === (this.archive === "archived")) &&
      (projectKey || this.projectFilter === "all" ||
        (fragment.projectId ?? "") === this.projectFilter));
    const content = html`<section class="fragments" aria-label="Fragments">
      ${projectKey ? html`<h2>Fragments</h2>` : ""}
      <p class="save-status" role="status" data-error=${this.failed ||
        this.message.startsWith("Could not")}>${this.message}</p>
      ${this.failed ? html`<p>Your local data has not been changed.</p>` : !this.loaded
        ? html`<p role="status">Opening fragments…</p>` : html`
        <details class="fragment-composer"><summary>+ New fragment</summary>
        <form class="fragment-create stack" data-gap="3" @submit=${(event: SubmitEvent) =>
          void this.create(event)}>
          <label class="field">New fragment
            <textarea name="text" rows="3" required .value=${live(this.draft)}
              @input=${(event: Event) => {
                const input = event.target as HTMLTextAreaElement;
                input.setCustomValidity(""); this.draft = input.value;
              }}></textarea></label>
          ${projectKey ? "" : html`<label class="field">Project
            <select aria-label="New fragment project" .value=${this.draftProject}
              @change=${(event: Event) => { this.draftProject =
                (event.target as HTMLSelectElement).value; }}>
              ${this.projectOptions(this.draftProject)}</select></label>`}
          <div><button class="button" type="submit" ?disabled=${this.busy}>
            Add fragment</button></div>
        </form></details>
        <m-search-list target=".fragment-list">
          <div slot="controller" class="fragment-filters">
            <label class="field fragment-search"><span>Search fragments</span>
              <input type="search" placeholder="Search fragments" .value=${this.search}
                @input=${(event: Event) => {
                this.search = (event.target as HTMLInputElement).value;
              }}></label>
            <label class="field">Archive
              <select aria-label="Fragment archive filter" .value=${this.archive}
                @change=${(event: Event) => {
                  this.archive = (event.target as HTMLSelectElement).value; this.render();
                }}><option value="active">Active</option>
                <option value="archived">Archived</option>
                <option value="all">All</option></select></label>
            ${projectKey ? "" : html`<label class="field">Project filter
              <select aria-label="Fragment project filter" .value=${this.projectFilter}
                @change=${(event: Event) => {
                  this.projectFilter = (event.target as HTMLSelectElement).value; this.render();
                }}><option value="all" ?selected=${this.projectFilter === "all"}>
                  All projects</option>
                ${this.projectOptions(this.projectFilter)}
              </select></label>`}
          </div>
          <ul class="fragment-list">${repeat(fragments, (fragment) => fragment._key,
            (fragment) => this.row(fragment))}</ul>
          <p slot="empty">No fragments match your search.</p>
        </m-search-list>
        ${fragments.length ? "" : html`<p class="group-empty">No fragments in this view yet.</p>`}
      `}</section>`;
    render(projectKey ? content : page({ title: "Fragments", content }), this);
    const searchList = this.querySelector<HTMLElement & { filter(): void }>("m-search-list");
    searchList?.filter();
  }
}
