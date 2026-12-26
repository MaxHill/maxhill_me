import { MElement } from "@maxhill/web-component-utils";
import { html, render } from "lit-html";
import { repeat } from "lit-html/directives/repeat.js";
import { live } from "lit-html/directives/live.js";
import { getDB, type DB, type Fragment, type Project } from "../db";
import { page } from "../parts/page";
import { picker } from "../parts/picker";
import { tenantInPath } from "../../../shared/tenant-data";

type FragmentEdit = { text: string; projectId: string; dirtyText: boolean;
  dirtyProject: boolean; saving: boolean; error: string; timer?: number };
// Keep unfinished edits when navigating between views in this browser tab.
const editsByDB = new WeakMap<DB, Map<string, FragmentEdit>>();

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
  private edits = new Map<string, FragmentEdit>();
  private draftKey = `projects-fragment-edits:${tenantInPath(location.pathname) ?? "local"}`;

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
      this.edits = editsByDB.get(this.db) ?? new Map();
      editsByDB.set(this.db, this.edits);
      this.restoreEdits();
      this.unsubscribe = this.db.subscribe(() => void this.load());
      await this.load();
    } catch (error) {
      this.failed = true;
      this.message = `Could not open fragments: ${String(error)}`;
      this.render();
    }
  }
  disconnectedCallback() {
    this.unsubscribe?.(); this.version++;
    for (const [key, edit] of this.edits) {
      if (!this.fragments.some((fragment) => fragment._key === key)) { continue; }
      clearTimeout(edit.timer);
      if (!edit.error) { void this.save(key, edit); }
    }
  }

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

  private editStatus(key: string, edit: FragmentEdit) {
    this.rememberEdits();
    const status = this.querySelector<HTMLElement>(`[data-edit-status="${key}"]`);
    if (status) {
      status.textContent = edit.error || (!edit.text.trim()
        ? "Fragment text is required. Your previous text is retained."
        : edit.dirtyText || edit.dirtyProject || edit.saving ? "Saving on this device…"
        : "Saved on this device. Changes sync when connected.");
      status.dataset["error"] = String(Boolean(edit.error || !edit.text.trim()));
    }
    const retry = this.querySelector<HTMLButtonElement>(`[data-edit-retry="${key}"]`);
    if (retry) { retry.hidden = !edit.error; }
  }

  private rememberEdits() {
    try {
      const pending = [...this.edits].filter(([, edit]) => edit.dirtyText || edit.dirtyProject)
        .map(([key, edit]) => [key, { text: edit.text, projectId: edit.projectId,
          dirtyText: edit.dirtyText, dirtyProject: edit.dirtyProject, error: edit.error }]);
      if (pending.length) { sessionStorage.setItem(this.draftKey, JSON.stringify(pending)); }
      else { sessionStorage.removeItem(this.draftKey); }
    } catch { /* The in-memory draft still survives navigation within this tab. */ }
  }

  private restoreEdits() {
    try {
      const pending: unknown = JSON.parse(sessionStorage.getItem(this.draftKey) ?? "[]");
      if (!Array.isArray(pending)) { return; }
      for (const item of pending) {
        if (!Array.isArray(item) || typeof item[0] !== "string" || !item[1] ||
          typeof item[1].text !== "string" || typeof item[1].projectId !== "string" ||
          this.edits.has(item[0])) { continue; }
        this.edits.set(item[0], { text: item[1].text, projectId: item[1].projectId,
          dirtyText: item[1].dirtyText === true, dirtyProject: item[1].dirtyProject === true,
          saving: false, error: "Unsaved edit restored. Retry saving." });
      }
    } catch { /* Storage can be unavailable. */ }
  }

  private async save(key: string, edit: FragmentEdit) {
    if (!this.db || edit.saving) { return; }
    clearTimeout(edit.timer);
    edit.saving = true;
    edit.error = "";
    this.editStatus(key, edit);
    try {
      while (edit.dirtyProject || (edit.dirtyText && edit.text.trim())) {
        const text = edit.text;
        const projectId = edit.projectId;
        const changes: { text?: string; projectId?: string } = {};
        if (edit.dirtyText && text.trim()) { changes.text = text.trim(); }
        if (edit.dirtyProject) { changes.projectId = projectId; }
        await this.db.table("fragments").set(key, changes);
        if (changes.text !== undefined && edit.text === text) { edit.dirtyText = false; }
        if (changes.projectId !== undefined && edit.projectId === projectId) {
          edit.dirtyProject = false;
        }
      }
    } catch (error) {
      edit.error = `Could not save fragment: ${String(error)}. Your edit is kept; retry.`;
    } finally {
      edit.saving = false;
      this.editStatus(key, edit);
    }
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
    return [{ value: "", label: "No project" },
      ...(value && value !== "all" && !this.projects.some((project) => project._key === value)
        ? [{ value, label: "Unavailable project" }] : []),
      ...this.projects.map((project) => ({ value: project._key, label: project.title }))];
  }

  private row(fragment: Fragment) {
    const edit = this.edits.get(fragment._key);
    const project = this.projects.find((item) => item._key === fragment.projectId);
    return html`<li class="fragment-row" data-keywords=${fragment.text}>
      ${edit ? html`<div class="stack" data-gap="3">
        <label class="field">Fragment text<textarea required rows="3" .value=${live(edit.text)}
          @input=${(event: Event) => { const input = event.target as HTMLTextAreaElement;
            edit.text = input.value; edit.dirtyText = true; edit.error = "";
            clearTimeout(edit.timer); this.editStatus(fragment._key, edit);
            edit.timer = window.setTimeout(() => void this.save(fragment._key, edit), 400); }}
          @blur=${() => void this.save(fragment._key, edit)}></textarea></label>
        ${picker({ id: `fragment-edit-${fragment._key}`, label: "Fragment project",
          value: edit.projectId, choices: this.projectOptions(edit.projectId), onPick: (value) => {
            edit.projectId = value; edit.dirtyProject = true; void this.save(fragment._key, edit);
            this.render();
          } })}
        <p class="save-status" role="status" data-edit-status=${fragment._key}></p>
        <div class="form-actions"><button class="quiet-action" type="button" hidden
          data-edit-retry=${fragment._key} @click=${() => void this.save(fragment._key, edit)}>
          Retry saving</button>
          <button class="quiet-action" type="button" @click=${async () => {
            await this.save(fragment._key, edit);
            if (!edit.error && !edit.saving && !edit.dirtyText && !edit.dirtyProject) {
              this.edits.delete(fragment._key); this.rememberEdits(); this.render();
            }
          }}>Done editing</button></div>
      </div>` : html`<p class="fragment-text">${fragment.text}</p>
        <p class="fragment-meta">${project?.title ??
          (fragment.projectId ? "Unavailable project" : "No project")}
          ${fragment.archived ? " · Archived" : ""}</p>
        <div class="fragment-actions"><button class="quiet-action"
          type="button" @click=${() => { this.edits.set(fragment._key,
            { text: fragment.text, projectId: fragment.projectId ?? "", dirtyText: false,
              dirtyProject: false, saving: false, error: "" }); this.render(); }}>
          Edit</button><button class="quiet-action" type="button"
          @click=${() => void this.archiveFragment(fragment)}>${fragment.archived
            ? "Restore" : "Archive"}</button></div>`}
    </li>`;
  }

  private emptyState(hasFragments: boolean) {
    return html`<m-empty-state slot="initial" title="$ fragments --list"
      message=${hasFragments ? "No fragments match these filters." :
        "No fragments yet. Capture an idea or a note."}>
      <button slot="action" class="button" data-variant="secondary" type="button"
        @click=${() => {
          if (hasFragments) { this.archive = "all"; this.projectFilter = "all"; this.render(); }
          else {
            const composer = this.querySelector<HTMLDetailsElement>(".fragment-composer");
            if (composer) { composer.open = true; }
            this.querySelector<HTMLTextAreaElement>(".fragment-create textarea")?.focus();
          }
        }}>${hasFragments ? "Show all fragments" : "New fragment"}</button>
    </m-empty-state>`;
  }

  private render() {
    const projectKey = this.getAttribute("project-key");
    const prefix = projectKey ? `project-${projectKey}` : "global";
    const hasFragments = this.fragments.some((fragment) => !projectKey ||
      fragment.projectId === projectKey);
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
          ${projectKey ? "" : picker({ id: `${prefix}-new-fragment-project`,
            label: "New fragment project", value: this.draftProject,
            choices: this.projectOptions(this.draftProject), onPick: (value) => {
              this.draftProject = value; this.render();
            } })}
          <div><button class="button" data-variant="secondary" type="submit" ?disabled=${this.busy}>
            Add fragment</button></div>
        </form></details>
        <m-search-list target=".fragment-list">
          <div slot="controller" class="fragment-filters">
            <label class="field fragment-search"><span>Search fragments</span>
              <input type="search" placeholder="Search fragments" .value=${live(this.search)}
                @input=${(event: Event) => {
                this.search = (event.target as HTMLInputElement).value;
              }}></label>
            ${picker({ id: `${prefix}-fragment-archive`, label: "Fragment archive filter",
              value: this.archive, choices: [{ value: "active", label: "Active" },
                { value: "archived", label: "Archived" }, { value: "all", label: "All" }],
              onPick: (value) => { this.archive = value; this.render(); } })}
            ${projectKey ? "" : picker({ id: `${prefix}-fragment-project-filter`,
              label: "Fragment project filter", value: this.projectFilter,
              choices: [{ value: "all", label: "All projects" },
                ...this.projectOptions(this.projectFilter)],
              onPick: (value) => { this.projectFilter = value; this.render(); } })}
          </div>
          <ul class="fragment-list">${repeat(fragments, (fragment) => fragment._key,
            (fragment) => this.row(fragment))}</ul>
          <m-empty-state slot="empty" title="$ fragments --search"
            message="No fragments match this search and these filters.">
            <button slot="action" class="button" data-variant="secondary" type="button"
              @click=${() => { this.search = ""; this.archive = "active";
                this.projectFilter = "all"; this.render(); }}>Clear search and filters</button>
          </m-empty-state>
          ${fragments.length ? "" : this.emptyState(hasFragments)}
        </m-search-list>
      `}</section>`;
    render(projectKey ? content : page({ title: "Fragments", content }), this);
    const searchList = this.querySelector<HTMLElement & { filter(): void }>("m-search-list");
    searchList?.filter();
    for (const [key, edit] of this.edits) { this.editStatus(key, edit); }
  }
}
