import { MElement } from "@maxhill/web-component-utils";
import type { MInput } from "@maxhill/components/m-input";
import { html, render } from "lit-html";
import { live } from "lit-html/directives/live.js";
import { getDB, taskFragmentKey, type DB, type Task, type Fragment, type Project,
  type TaskFragmentLink } from "../db";
import { itemPath } from "./page";
import { picker } from "./picker";
import { PageCommands } from "../page-commands";

/** Both directions read and change the same relationship records in the current database. */
export class MItemLinks extends MElement {
  static tagName = "m-item-links";
  static observedAttributes = ["task-key", "fragment-key"];
  private db?: DB;
  private tasks: Task[] = [];
  private fragments: Fragment[] = [];
  private projects: Project[] = [];
  private links: TaskFragmentLink[] = [];
  private pendingLink: TaskFragmentLink | undefined;
  private unsubscribe?: () => void;
  private commands = new PageCommands();
  private version = 0;
  private loaded = false;
  private failed = false;
  private message = "";
  private error = false;
  private open = false;
  private search = "";
  private includeInactive = false;
  private busy = false;
  private draft: { key: string; title: string; projectId: string } | undefined;
  private get taskKey() { return this.getAttribute("task-key"); }
  private get fragmentKey() { return this.getAttribute("fragment-key"); }

  attributeChangedCallback() {
    this.open = false; this.search = ""; this.includeInactive = false;
    this.draft = undefined; this.message = "";
    this.render();
  }

  async connectedCallback() {
    this.render();
    try {
      this.db = await getDB();
      if (!this.isConnected) { return; }
      this.unsubscribe = this.db.subscribe(() => void this.load());
      await this.load();
    } catch (error) { this.loadError(error); }
  }

  disconnectedCallback() {
    this.unsubscribe?.(); this.commands.clear(); this.version++;
  }

  private loadError(error: unknown) {
    this.failed = this.error = true;
    this.message = `Could not load links: ${String(error)}. Your items are unchanged.`;
    this.render();
  }

  private async load() {
    const version = ++this.version;
    try {
      const snapshot = await this.db!.snapshot([
        "tasks", "fragments", "projects", "taskFragmentLinks",
      ]);
      if (!this.isConnected || version !== this.version) { return; }
      this.tasks = snapshot.tasks; this.fragments = snapshot.fragments;
      this.projects = snapshot.projects; this.links = snapshot.taskFragmentLinks;
      this.loaded = true;
      if (this.failed) { this.message = ""; this.error = false; }
      this.failed = false; this.render();
    } catch (error) {
      if (this.isConnected && version === this.version) { this.loadError(error); }
    }
  }

  private showPicker = () => {
    this.open = !this.open; this.render();
    if (this.open) { this.querySelector<HTMLElement>("m-input")?.focus(); }
  };

  private createDraft = () => {
    const fragment = this.fragments.find((item) => item._key === this.fragmentKey);
    if (!fragment) { return; }
    this.draft ??= { key: crypto.randomUUID(), title: "", projectId: fragment.projectId ?? "" };
    this.render(); this.querySelector<HTMLElement>("[data-linked-title]")?.focus();
  };

  private async changeLink(key: string, linked: boolean) {
    if (!this.db || this.busy) { return; }
    const taskId = this.taskKey ?? key, fragmentId = this.fragmentKey ?? key;
    this.pendingLink = { _key: taskFragmentKey(taskId, fragmentId), taskId, fragmentId, linked };
    this.busy = true; this.render();
    try {
      await this.db.write(async (tx) => {
        if (linked && (!await tx.table("tasks").get(taskId) ||
          !await tx.table("fragments").get(fragmentId))) {
          throw new Error("This item is no longer available");
        }
        await tx.table("taskFragmentLinks").set(taskFragmentKey(taskId, fragmentId),
          { taskId, fragmentId, linked });
      });
      this.error = false;
      this.message = `${linked ? "Linked" : "Unlinked"} on this device. ` +
        "Changes sync when connected.";
      await this.load();
    } catch (error) {
      this.error = true; this.message = `Could not change link: ${String(error)}. Try again.`;
    } finally { this.pendingLink = undefined; this.busy = false; this.render(); }
  }

  private async createTask(event: Event) {
    event.preventDefault();
    const draft = this.draft, fragmentId = this.fragmentKey;
    if (!draft?.title.trim() || !fragmentId || !this.db || this.busy) { return; }
    this.busy = true; this.render();
    try {
      await this.db.write(async (tx) => {
        if (!await tx.table("fragments").get(fragmentId)) {
          throw new Error("The fragment is no longer available");
        }
        if (!await tx.table("tasks").get(draft.key)) {
          await tx.table("tasks").set(draft.key, { title: draft.title.trim(), description: "",
            projectId: draft.projectId, status: "todo", createdAt: new Date().toISOString() });
        }
        await tx.table("taskFragmentLinks").set(taskFragmentKey(draft.key, fragmentId),
          { taskId: draft.key, fragmentId, linked: true });
      });
      if (this.draft === draft) { this.draft = undefined; }
      this.error = false; this.message = "Task created and linked. The fragment is unchanged.";
      await this.load();
    } catch (error) {
      this.error = true;
      this.message = `Could not create linked task: ${String(error)}. Your draft is kept; retry.`;
    } finally { this.busy = false; this.render(); }
  }

  private projectName(key?: string) {
    return this.projects.find((item) => item._key === key)?.title ??
      (key ? "Unavailable project" : "No project");
  }

  private draftForm() {
    const draft = this.draft;
    if (!draft) { return ""; }
    return html`<form class="stack" data-gap="3" aria-label="Create linked task"
      @submit=${(event: Event) => void this.createTask(event)}>
      <p class="empty-copy">This fragment will be linked as context. Its text stays here.</p>
      <m-input data-linked-title class="field" label="Linked task title" required
        .value=${live(draft.title)} @input=${(event: Event) => {
          draft.title = String((event.target as MInput).value ?? "");
        }}></m-input>
      ${picker({ label: "Linked task project", value: draft.projectId,
        choices: [{ value: "", label: "No project" },
          ...(draft.projectId && !this.projects.some((p) => p._key === draft.projectId)
            ? [{ value: draft.projectId, label: "Unavailable project" }] : []),
          ...this.projects.map((p) => ({ value: p._key, label: p.title }))],
        onPick: (value) => { draft.projectId = value; } })}
      <div class="form-actions"><button class="button" type="submit" ?disabled=${this.busy}>
        Create linked task</button><button class="quiet-action" type="button" ?disabled=${this.busy}
        @click=${() => { this.draft = undefined; this.render(); }}>Cancel</button></div>
    </form>`;
  }

  private get items() {
    return (this.taskKey ? this.fragments : this.tasks).map((item) => ({
      key: item._key, label: "text" in item ? item.text : item.title,
      projectId: item.projectId,
      inactive: "archived" in item ? item.archived : item.status === "done",
      status: "archived" in item ? (item.archived ? "Archived" : "")
        : item.status === "done" ? "Done" : "Todo",
    }));
  }

  private render() {
    const taskKey = this.taskKey, fragmentKey = this.fragmentKey;
    const owner = taskKey ? this.tasks.find((item) => item._key === taskKey)
      : this.fragments.find((item) => item._key === fragmentKey);
    const noun = taskKey ? "fragment" : "task", items = this.items;
    const relationships = this.pendingLink ? [...this.links.filter((link) =>
      link._key !== this.pendingLink!._key), this.pendingLink] : this.links;
    const linked = new Set(relationships.filter((link) => link.linked &&
      (taskKey ? link.taskId === taskKey : link.fragmentId === fragmentKey))
      .map((link) => taskKey ? link.fragmentId : link.taskId));
    const selected = items.filter((item) => linked.has(item.key));
    const choices = items.filter((item) => (this.includeInactive || !item.inactive) &&
      `${item.label} ${this.projectName(item.projectId)}`.toLocaleLowerCase()
        .includes(this.search.toLocaleLowerCase()))
      .sort((a, b) => Number(a.inactive) - Number(b.inactive) ||
        Number(b.projectId === owner?.projectId) - Number(a.projectId === owner?.projectId) ||
        a.label.localeCompare(b.label));
    const detail = `/${taskKey ? "tasks" : "fragments"}/${
      encodeURIComponent(taskKey ?? fragmentKey ?? "")}`;
    const metadata = (item: typeof items[number]) => [item.status,
      !taskKey || item.projectId !== owner?.projectId ? this.projectName(item.projectId) : ""]
      .filter(Boolean).join(" · ");
    this.commands.set(owner && this.isConnected ? [
      { id: "link-item", label: `Link ${noun}…`, group: "Links", run: this.showPicker },
      ...(!taskKey ? [{ id: "create-linked-task", label: "Create linked task…", group: "Links",
        run: this.createDraft }] : []),
    ] : []);
    render(html`<section class="item-links stack" data-gap="3"
      aria-label=${taskKey ? "Fragments" : "Linked tasks"}>
      <h2 class="detail-heading">${taskKey ? "Linked fragments" : "Linked tasks"}</h2>
      <p role="status" class="link-status" data-error=${this.error}>${this.message}</p>
      ${!this.loaded && !this.failed ? html`<p role="status">Loading links…</p>` : ""}
      ${this.failed ? html`<button type="button" class="quiet-action"
        @click=${() => this.db ? void this.load() : location.reload()}>Retry loading links</button>`
        : this.loaded && owner ? html`
        <ul class="linked-items">${selected.map((item) => html`<li>
          <a href=${itemPath(taskKey ? "fragments" : "tasks", item.key, detail)}>
            <span class="linked-preview">${item.label}</span><small>${metadata(item)}</small></a>
          <button class="quiet-action" type="button" ?disabled=${this.busy}
            aria-label=${`Unlink ${item.label}`}
            @click=${() => void this.changeLink(item.key, false)}>
            Unlink</button></li>`)}</ul>
        ${!selected.length ? html`<p class="empty-copy">No linked ${noun}s.</p>` : ""}
        <div class="form-actions"><button class="quiet-action" type="button"
          aria-expanded=${this.open} @click=${this.showPicker}>Link ${noun}…</button>
          ${!taskKey ? html`<button class="quiet-action" type="button"
            @click=${this.createDraft}>Create task…</button>` : ""}</div>
        ${this.open ? html`<div class="link-picker stack" data-gap="2">
          <m-input class="field" label=${`Search ${noun}s`} type="search"
            .value=${live(this.search)} @input=${(event: Event) => {
              this.search = String((event.target as MInput).value ?? "");
              this.render(); }}></m-input>
          <label class="link-choice"><input type="checkbox" .checked=${live(this.includeInactive)}
            @change=${(event: Event) => {
              this.includeInactive = (event.target as HTMLInputElement).checked; this.render();
            }}>Include ${taskKey ? "archived" : "completed"}</label>
          <ul class="link-choices">${choices.map((item) => html`<li><label class="link-choice">
            <input type="checkbox" .checked=${live(linked.has(item.key))} ?disabled=${this.busy}
              @change=${(event: Event) => void this.changeLink(item.key,
                (event.target as HTMLInputElement).checked)}>
            <span><span class="linked-preview">${item.label}</span>
              <small>${this.projectName(item.projectId)}${item.status
                ? ` · ${item.status}` : ""}</small>
            </span></label></li>`)}</ul>
          ${!choices.length ? html`<p class="empty-copy">No matching ${noun}s.</p>` : ""}
          <button type="button" class="quiet-action" @click=${this.showPicker}>Close picker</button>
        </div>` : ""}
        ${this.draftForm()}` : ""}
    </section>`, this);
  }
}
