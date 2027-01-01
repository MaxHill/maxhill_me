import { MElement } from "@maxhill/web-component-utils";
import { MReorderList } from "@maxhill/components/m-reorder-list";
import type { MTextarea } from "@maxhill/components/m-textarea";
import { html, render } from "lit-html";
import { repeat } from "lit-html/directives/repeat.js";
import { live } from "lit-html/directives/live.js";
import { getDB, type DB, type Fragment, type Project } from "../db";
import { itemPath, page, pathKey, projectLink } from "../parts/page";
import { signal } from "../parts/fragment-help";
import { offerUndo } from "../parts/notice";
import { picker } from "../parts/picker";
import { listHeading, reorder } from "../parts/reorder";
import { ordered } from "../order";
import { tenantInPath } from "../../../shared/tenant-data";

type FragmentEdit = { text: string; projectId: string; dirtyText: boolean;
  dirtyProject: boolean; saving: boolean; error: string; timer?: number };
// Keep unfinished edits when navigating between views in this browser tab.
const editsByDB = new WeakMap<DB, Map<string, FragmentEdit>>();

export class MFragmentsPage extends MElement {
  static tagName = "m-fragments-page";
  static observedAttributes = ["project-key", "fragment-key", "return-path"];
  private db?: DB;
  private fragments: Fragment[] = [];
  private projects: Project[] = [];
  private unsubscribe?: () => void;
  private version = 0;
  private loaded = false;
  private failed = false;
  private message = "";
  private showArchived = false;
  private projectFilter = "all";
  private edits = new Map<string, FragmentEdit>();
  private draftKey = `projects-fragment-edits:${tenantInPath(location.pathname) ?? "local"}`;

  attributeChangedCallback(name: string, previous: string | null) {
    if (!this.db) { return; }
    if (name === "fragment-key" && previous) { this.flushEdit(previous); this.message = ""; }
    if (name === "project-key") { this.showArchived = false; }
    this.render();
  }
  async connectedCallback() {
    this.render();
    try {
      this.db = await getDB();
      if (!this.isConnected) { return; }
      this.edits = editsByDB.get(this.db) ?? new Map();
      editsByDB.set(this.db, this.edits);
      this.restoreEdits();
      this.unsubscribe = this.db.subscribe((event) => void this.load(event.source === "local"));
      await this.load();
    } catch (error) {
      this.failed = true;
      this.message = `Could not open fragments: ${String(error)}`;
      this.render();
    }
  }
  disconnectedCallback() {
    this.unsubscribe?.(); this.version++;
    const key = this.getAttribute("fragment-key");
    if (key) { this.flushEdit(key); }
  }

  private flushEdit(key: string) {
    const edit = this.edits.get(key);
    if (!edit) { return; }
    clearTimeout(edit.timer);
    if (!edit.error) { void this.save(key, edit); }
  }

  private async load(local = false) {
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
    const previous = new Map(this.fragments.map((fragment) => [fragment._key, fragment]));
    const current = new Map(fragments.map((fragment) => [fragment._key, fragment]));
    const changed = local && this.loaded ? [...new Set([...previous.keys(), ...current.keys()])]
      .filter((key) => previous.get(key)?.archived !== current.get(key)?.archived
        || previous.get(key)?.projectId !== current.get(key)?.projectId) : [];
    this.fragments = fragments;
    this.projects = projects.sort((a, b) => a.title.localeCompare(b.title));
    this.loaded = true;
    MReorderList.transition(this, () => this.render(), changed);
  }

  private editStatus(key: string, edit: FragmentEdit) {
    this.rememberEdits();
    const status = this.querySelector<HTMLElement>(`[data-edit-status="${CSS.escape(key)}"]`);
    if (status) {
      status.textContent = edit.error || (!edit.text.trim()
        ? "Fragment text is required. Your previous text is retained."
        : edit.dirtyText || edit.dirtyProject || edit.saving ? "Saving on this device…"
        : "Saved on this device. Changes sync when connected.");
      status.dataset["error"] = String(Boolean(edit.error || !edit.text.trim()));
    }
    const retry = this.querySelector<HTMLButtonElement>(`[data-edit-retry="${CSS.escape(key)}"]`);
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
      this.message = "";
      offerUndo(this, this.db, { ...fragment, archived: !fragment.archived });
    } catch (error) { this.message = `Could not change fragment: ${String(error)}.`; }
    this.render();
  }

  private projectOptions(value: string) {
    return [{ value: "", label: "No project" },
      ...(value && value !== "all" && !this.projects.some((project) => project._key === value)
        ? [{ value, label: "Unavailable project" }] : []),
      ...this.projects.map((project) => ({ value: project._key, label: project.title }))];
  }

  private detail(fragment: Fragment) {
    const edit = this.edits.get(fragment._key);
    return edit ? html`<section class="detail-content stack" data-gap="4"
        aria-label="Edit fragment">
        <h2 class="detail-heading">Fragment details</h2>
        <m-textarea class="field" label="Fragment text" required rows="6" .value=${live(edit.text)}
          @input=${(event: Event) => { const input = event.target as MTextarea;
            edit.text = String(input.value ?? ""); edit.dirtyText = true; edit.error = "";
            clearTimeout(edit.timer); this.editStatus(fragment._key, edit);
            edit.timer = window.setTimeout(() => void this.save(fragment._key, edit), 400); }}
          @blur=${() => void this.save(fragment._key, edit)}></m-textarea>
        <p class="save-status" role="status" data-edit-status=${fragment._key}></p>
        <section class="detail-section stack" data-gap="4" aria-label="Properties">
        <h2 class="detail-heading">Properties</h2>
        ${picker({ label: "Fragment project",
          value: edit.projectId, choices: this.projectOptions(edit.projectId), onPick: (value) => {
            edit.projectId = value; edit.dirtyProject = true; void this.save(fragment._key, edit);
            this.render();
          } })}
        </section>
        <div class="form-actions"><button class="quiet-action" type="button" hidden
          data-edit-retry=${fragment._key} @click=${() => void this.save(fragment._key, edit)}>
          Retry saving</button>
          <button class="quiet-action" type="button" @click=${async () => {
            await this.save(fragment._key, edit);
            if (!edit.error && !edit.saving && !edit.dirtyText && !edit.dirtyProject) {
              this.edits.delete(fragment._key); this.rememberEdits(); this.render();
            }
          }}>Done editing</button></div>
      </section>` : html`<section class="detail-content stack" data-gap="3">
        <h2 class="detail-heading">Fragment text</h2>
        <p class="fragment-text">${fragment.text}</p>
        <div class="fragment-actions"><button class="quiet-action"
          type="button" @click=${() => { this.edits.set(fragment._key,
            { text: fragment.text, projectId: fragment.projectId ?? "", dirtyText: false,
              dirtyProject: false, saving: false, error: "" }); this.render();
              this.querySelector<MTextarea>("m-textarea")?.focus(); }}>
          Edit</button><button class="quiet-action" type="button"
          @click=${() => void this.archiveFragment(fragment)}>${fragment.archived
            ? "Restore" : "Archive"}</button></div></section>`;
  }

  private projectName(key?: string) {
    return this.projects.find((item) => item._key === key)?.title ??
      (key ? "Unavailable project" : "No project");
  }

  private list(fragments: Fragment[], projectKey: string | null, rows: Fragment[]) {
    const from = projectKey ? `/projects/${encodeURIComponent(projectKey)}/fragments`
      : "/fragments";
    const archived = fragments[0]?.archived;
    return html`${listHeading(archived ? "archived" : "active",
      archived ? "Archived" : "Active", fragments.length)}
      <m-reorder-list motion="crt"><ul class="fragment-list">
      ${repeat(fragments, (fragment) => fragment._key,
      (fragment) => html`<li class="fragment-row" data-key=${fragment._key}>
      ${signal}
      <a data-item class="fragment-link"
        href=${itemPath("fragments", fragment._key, from)}>
        <span class="fragment-preview">${fragment.text}</span>
      </a>
      ${projectKey ? "" : projectLink(this.projects, fragment.projectId, "fragments")}
      ${reorder({ db: this.db!, table: "fragments", projectId: projectKey,
        rows, visible: fragments, row: fragment, label: fragment.text.split("\n")[0]!.slice(0, 80),
        result: (message) => { this.message = message; this.render(); } })}</li>`)}
      </ul></m-reorder-list>`;
  }

  private render() {
    const projectKey = this.getAttribute("project-key");
    const key = this.getAttribute("fragment-key");
    if (key) {
      const fragment = this.fragments.find((item) => item._key === key);
      const href = this.getAttribute("return-path") || (fragment?.projectId
        ? `/projects/${encodeURIComponent(fragment.projectId)}/fragments` : "/fragments");
      const originProject = href.split("/")[2];
      const context = fragment ? `Fragment · ${this.projectName(fragment.projectId)}` +
        (fragment.archived ? " · Archived" : "") : undefined;
      if (fragment && this.isConnected) { document.title = "Fragment · Projects"; }
      render(page({ title: fragment ? "Fragment" : this.failed ? "Could not open fragment"
        : this.loaded ? "Fragment not found" : "Opening fragment…", detail: true, context,
      back: { href, label: href.startsWith("/tasks/") ? "Task"
        : originProject ? this.projectName(pathKey(originProject))
        : href === "/search" ? "Search" : "Fragments" },
      content: html`<p class="save-status" role="status"
        data-error=${this.message.startsWith("Could not")}>
        ${this.message}</p>${fragment ? html`${this.detail(fragment)}
          <m-item-links fragment-key=${fragment._key}></m-item-links>` : ""}` }), this);
      const edit = this.edits.get(key);
      if (edit) { this.editStatus(key, edit); }
      return;
    }
    const rows = ordered(this.fragments.filter((fragment) =>
      !projectKey || fragment.projectId === projectKey), "fragments", projectKey);
    const fragments = rows.filter((fragment) => projectKey || this.projectFilter === "all" ||
      (fragment.projectId ?? "") === this.projectFilter);
    const active = fragments.filter((fragment) => !fragment.archived);
    const archived = fragments.filter((fragment) => fragment.archived);
    const content = html`<section class="fragments" aria-label="Fragments">
      <div class="inline-capture"></div>
      <p class="save-status" role="status" data-error=${this.failed ||
        this.message.startsWith("Could not")}>${this.message}</p>
      ${this.failed ? html`<p>Your local data has not been changed.</p>` : !this.loaded
        ? html`<p role="status">Opening fragments…</p>` : html`
        ${projectKey || !this.projects.length ? "" : html`<details class="disclosure">
          <summary>Filter by project</summary>${picker({ label: "Fragment project filter",
            value: this.projectFilter,
            choices: [{ value: "all", label: "All projects" },
              ...this.projectOptions(this.projectFilter)],
            onPick: (value) => { this.projectFilter = value; this.render(); } })}</details>`}
        ${active.length ? this.list(active, projectKey, rows)
          : html`<p class="empty-copy">No active fragments.</p>`}
        ${archived.length ? html`<div><button type="button" class="quiet-action"
          aria-expanded=${this.showArchived} @click=${() => {
            this.showArchived = !this.showArchived; this.render();
          }}>${this.showArchived ? "Hide" : "Show"} archived
          <span class="count">${archived.length}</span>
        </button>${this.showArchived ? this.list(archived, projectKey, rows) : ""}</div>` : ""}
      `}</section>`;
    render(projectKey ? content : page({ title: "All fragments", content }), this);
  }
}
