import { MElement } from "@maxhill/web-component-utils";
import type { MInput } from "@maxhill/components/m-input";
import type { MTextarea } from "@maxhill/components/m-textarea";
import { html, nothing, render } from "lit-html";
import { live } from "lit-html/directives/live.js";
import { getDB, type DB, type Project } from "../db";
import { PageCommands } from "../page-commands";
import { notice } from "./notice";
import { fragmentHelp } from "./fragment-help";
import { picker } from "./picker";

type Kind = "task" | "fragment";
type Draft = { text: string; description: string; projectId: string; error: string };

/** One on-demand composer, with a draft per item type and workspace. */
export class MTaskAdd extends MElement {
  static tagName = "m-task-add";
  private commands = new PageCommands();
  private db?: DB;
  private projects: Project[] = [];
  private drafts = new Map<string, Draft>();
  private inline: HTMLElement | null = null;
  private expanded = false;
  private origin = "";
  private defaultKind: Kind = "task";
  private kind: Kind = "task";
  private busy = false;
  private message = "";
  private unsubscribe?: () => void;
  private version = 0;
  private get draftKey() { return `${this.kind}:${this.origin}`; }
  private get draft(): Draft {
    let draft = this.drafts.get(this.draftKey);
    if (!draft) {
      draft = { text: "", description: "", projectId: this.origin, error: "" };
      this.drafts.set(this.draftKey, draft);
    }
    return draft;
  }
  private get dialog() { return this.querySelector("dialog"); }

  // The router retains this element for the workspace, even when a list unmounts.
  attachTo(target: HTMLElement | null) {
    const origin = this.getAttribute("project-key") ?? "";
    const kind = this.getAttribute("kind") === "fragment" ? "fragment" : "task";
    if (target === this.inline && origin === this.origin && kind === this.defaultKind) { return; }
    if (this.inline) { render(nothing, this.inline); }
    this.dialog?.close();
    this.inline = target;
    this.origin = origin;
    this.defaultKind = this.kind = kind;
    this.expanded = false;
    this.render();
  }

  async connectedCallback() {
    this.render();
    document.addEventListener("click", this.trigger);
    this.commands.set([
      { id: "new-task", label: "New task", group: "Capture", run: () => this.open("task") },
      { id: "new-fragment", label: "New fragment", group: "Capture",
        run: () => this.open("fragment") },
    ]);
    try {
      const db = await getDB();
      if (!this.isConnected) { return; }
      this.db = db;
      this.unsubscribe = db.subscribe(() => void this.loadProjects());
      await this.loadProjects();
    } catch (error) {
      this.message = `Could not open quick add: ${String(error)}`;
      if (this.isConnected) { this.render(); }
    }
  }

  disconnectedCallback() {
    document.removeEventListener("click", this.trigger);
    this.stopTrackingViewport();
    this.commands.clear();
    this.unsubscribe?.();
    this.version++;
  }

  private async loadProjects() {
    const version = ++this.version;
    try {
      const projects: Project[] = [];
      for await (const project of this.db!.table("projects").index("byCreatedAt").query()) {
        projects.push(project);
      }
      if (!this.isConnected || version !== this.version) { return; }
      this.projects = projects.sort((a, b) => a.title.localeCompare(b.title));
      this.render();
    } catch (error) {
      if (!this.isConnected || version !== this.version) { return; }
      this.message = `Could not load projects: ${String(error)}`;
      this.render();
    }
  }

  private trigger = (event: MouseEvent) => {
    if ((event.target as Element).closest("[data-quick-add]")) {
      this.open(this.kind);
    }
  };

  private open(kind: Kind) {
    if (this.dialog?.open) { return; }
    this.expanded = true;
    this.kind = kind;
    this.render();
    if (this.inline) {
      this.inline.scrollIntoView({ block: "nearest" });
    } else {
      this.dialog?.showModal();
      visualViewport?.addEventListener("resize", this.positionDialog);
      visualViewport?.addEventListener("scroll", this.positionDialog);
      this.positionDialog();
    }
    (this.inline ?? this).querySelector<HTMLElement>("[data-entry]")?.focus();
  }

  private positionDialog = () => {
    const viewport = visualViewport;
    const dialog = this.dialog;
    if (!viewport || !dialog) { return; }
    if (viewport.scale === 1 && viewport.height < innerHeight) {
      dialog.style.setProperty("--capture-height", `${viewport.height}px`);
      dialog.style.setProperty("--capture-top", `${viewport.offsetTop}px`);
    } else {
      dialog.style.removeProperty("--capture-height");
      dialog.style.removeProperty("--capture-top");
    }
  };

  private stopTrackingViewport = () => {
    visualViewport?.removeEventListener("resize", this.positionDialog);
    visualViewport?.removeEventListener("scroll", this.positionDialog);
  };

  private minimise = () => {
    if (this.busy) { return; }
    this.dialog?.close();
    this.expanded = false;
    this.render();
    this.inline?.querySelector<HTMLElement>(".capture-preview")?.focus({ preventScroll: true });
  };

  private create = async (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const draft = this.draft;
    const draftKey = this.draftKey;
    const kind = this.kind;
    const locationAtSubmit = location.href;
    const entry = draft.text;
    const description = draft.description;
    const text = entry.trim();
    const input = form.querySelector<MInput | MTextarea>("[data-entry]")!;
    const field = kind === "task" ? "a task title" : "fragment text";
    input.setCustomValidity(text ? "" : `Enter ${field}.`);
    if (!form.reportValidity() || this.busy || !this.db) { return; }
    if (draft.projectId && !this.projects.some((project) => project._key === draft.projectId)) {
      draft.error = "Choose an available project or No project.";
      this.render(); return;
    }
    this.busy = true;
    draft.error = "";
    this.render();
    let saved = false;
    try {
      const key = crypto.randomUUID();
      const fields = { projectId: draft.projectId, createdAt: new Date().toISOString() };
      if (kind === "task") {
        await this.db.table("tasks").set(key, { ...fields, title: text,
          description, status: "todo" });
      } else {
        await this.db.table("fragments").set(key, { ...fields, text, archived: false });
      }
      if (draft.text === entry) {
        draft.text = "";
        input.formResetCallback();
      }
      if (draft.description === description) { draft.description = ""; }
      saved = true;
      if (!this.isConnected) { return; }
      const name = this.projects.find((project) => project._key === draft.projectId)?.title;
      const message = `${kind === "task" ? "Task" : "Fragment"} added${name ? ` to ${name}` : ""}.`;
      const scope = draft.projectId ? `/projects/${encodeURIComponent(draft.projectId)}` : "";
      const destination = kind === "fragment" ? `${scope}/fragments` : scope || "/";
      notice(this, message, html`<a href=${destination}>View</a>`);
    } catch (error) {
      draft.error = `Could not add ${kind}: ${String(error)}. Your draft is kept. Try again.`;
    }
    finally {
      this.busy = false;
      if (this.isConnected) {
        this.render();
        if (saved && form.isConnected && this.expanded && draftKey === this.draftKey
          && location.href === locationAtSubmit && (document.activeElement === document.body
            || form.contains(document.activeElement))) {
          input.focus({ preventScroll: true });
        }
      }
    }
  };

  private form() {
    const draft = this.draft;
    const updateText = (event: Event) => {
      const input = event.target as MInput | MTextarea;
      draft.text = String(input.value ?? "");
      input.setCustomValidity("");
    };
    return html`<form class="stack capture-form" data-gap="2" aria-label="Quick add"
      aria-busy=${this.busy}
      @focusout=${(event: FocusEvent) => {
        const input = event.target as MInput | MTextarea;
        if (input.hasAttribute("data-entry") && !input.value && !input.validity.customError) {
          input.formResetCallback();
        }
      }}
      @submit=${this.create}>
        <fieldset class="capture-fields stack" data-gap="3">
          <div class="capture-entry">
            ${this.kind === "task" ? html`<m-input class="field" label="New task title"
              name="title" data-entry required autocomplete="off" placeholder="Add a task…"
              .value=${live(draft.text)} @input=${updateText}></m-input>` : html`
              <m-textarea class="field" label="Fragment text" name="text" data-entry required
                rows="2" placeholder="What have you noticed?"
                .value=${live(draft.text)} @input=${updateText}></m-textarea>`}
            ${this.kind === "fragment" ? fragmentHelp("capture") : nothing}
            ${this.inline ? html`<button type="button" class="icon-button minimise"
              aria-label="Minimise capture" title="Minimise capture (Esc)" @click=${this.minimise}>
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor"
                stroke-width="1.5" aria-hidden="true"><path d="m4 13 6-6 6 6"/></svg>
            </button>` : nothing}
          </div>
          ${this.kind === "task" ? html`<details class="disclosure" ?open=${!!draft.description}>
            <summary>Description (optional)</summary>
            <m-textarea class="field" rows="2" name="description"
              label="Description (optional)" .value=${live(draft.description)}
              @input=${(event: Event) => {
                draft.description = String((event.target as MTextarea).value ?? "");
              }}></m-textarea></details>` : nothing}
          <div class="capture-pickers stack" data-gap="3" ?inert=${this.busy}>
            ${picker({ label: "Type", value: this.kind,
              choices: [{ value: "task", label: "Task" }, { value: "fragment", label: "Fragment" }],
              onPick: (value) => { if (value === "task" || value === "fragment") {
                this.kind = value; this.render();
              } } })}
            ${picker({ label: "Project", value: draft.projectId,
              choices: [{ value: "", label: "No project" },
                ...(draft.projectId && !this.projects.some(({ _key }) => _key === draft.projectId)
                  ? [{ value: draft.projectId, label: "Unavailable project" }] : []),
                ...this.projects.map((project) => ({ value: project._key, label: project.title }))],
              onPick: (value) => { draft.projectId = value; this.render(); } })}
          </div>
        </fieldset>
        <p class="save-status" role="status" data-error="true">${draft.error || this.message}</p>
        <div class="form-actions"><button class="button" type="submit"
          ?disabled=${!this.db || this.busy}>
          Add ${this.kind}</button></div>
      </form>`;
  }

  private keydown = (event: KeyboardEvent) => {
    if (event.isComposing || document.querySelector(".fragment-help:popover-open")) { return; }
    const target = event.target as HTMLElement;
    if (target.closest('m-combobox[aria-expanded="true"]')) { return; }
    if (event.key === "Escape") {
      event.preventDefault(); this.minimise();
    } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault(); target.closest("form")?.requestSubmit();
    }
  };

  private preview() {
    const draft = this.draft;
    const other = this.kind === "task" ? "fragment" : "task";
    const pending = this.drafts.get(`${other}:${this.origin}`);
    const text = draft.text || draft.description;
    return html`<div class="capture-entry"><button type="button" class="capture-preview"
      aria-expanded="false" @focus=${(event: FocusEvent) => {
        if (event.relatedTarget && (event.target as Element).matches(":focus-visible")) {
          this.open(this.kind);
        }
      }}
      @click=${() => this.open(this.kind)}>
      <span aria-hidden="true">+</span><span>${text || (this.kind === "task"
        ? "Add a task…" : "What have you noticed?")}</span>
      ${text ? html`<small>Resume ${this.kind}</small>` : nothing}</button>
      ${this.kind === "fragment" ? fragmentHelp("list") : nothing}</div>
      ${pending?.text || pending?.description ? html`<button type="button" class="quiet-action"
        @click=${() => this.open(other)}>Resume ${other}</button>` : nothing}`;
  }

  private render() {
    if (this.inline) {
      render(this.expanded ? this.form() : this.preview(), this.inline);
    }
    render(html`${this.inline ? nothing : html`<dialog class="quick-add"
      aria-labelledby="quick-add-title" @close=${this.stopTrackingViewport}
      @cancel=${(event: Event) => { if (this.busy) { event.preventDefault(); } }}>
      <div class="quick-add-heading"><h2 id="quick-add-title">Quick add</h2>
        <button type="button" class="quiet-action" ?disabled=${this.busy}
          @click=${this.minimise}>Close ×</button></div>
      ${this.expanded ? this.form() : nothing}</dialog>`}`, this);
    (this.inline ?? this).querySelector("form")?.addEventListener("keydown", this.keydown, true);
  }
}
