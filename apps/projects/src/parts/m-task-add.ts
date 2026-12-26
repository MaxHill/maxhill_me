import { MElement } from "@maxhill/web-component-utils";
import { html, render } from "lit-html";
import { live } from "lit-html/directives/live.js";
import { getDB, type DB, type Project } from "../db";
import { goTo, PageCommands } from "../page-commands";

type Kind = "task" | "fragment";
type Draft = { text: string; description: string; projectId: string };

/** One on-demand composer, with a draft per item type and workspace. */
export class MTaskAdd extends MElement {
  static tagName = "m-task-add";
  private commands = new PageCommands();
  private db?: DB;
  private projects: Project[] = [];
  private drafts: Partial<Record<Kind, Draft>> = {};
  private kind: Kind = "task";
  private busy = false;
  private message = "";
  private notice = "";
  private unsubscribe?: () => void;
  private stopNotice?: number;
  private version = 0;
  private get draft(): Draft {
    return this.drafts[this.kind] ??= { text: "", description: "",
      projectId: this.getAttribute("project-key") ?? "" };
  }
  private get dialog() { return this.querySelector("dialog"); }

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
    clearTimeout(this.stopNotice);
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
      this.open(this.getAttribute("kind") === "fragment" ? "fragment" : "task");
    }
  };

  private open(kind: Kind) {
    if (this.dialog?.open) { return; }
    this.selectKind(kind);
    this.dialog?.showModal();
    visualViewport?.addEventListener("resize", this.positionDialog);
    visualViewport?.addEventListener("scroll", this.positionDialog);
    this.positionDialog();
    this.querySelector<HTMLElement>("[autofocus]")?.focus();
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

  private selectKind(kind: Kind) {
    this.kind = kind;
    if (!this.draft.text && !this.draft.description) { delete this.drafts[kind]; }
    this.render();
  }

  private create = async (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const draft = this.draft;
    const kind = this.kind;
    const text = draft.text.trim();
    const input = form.querySelector<HTMLInputElement | HTMLTextAreaElement>("[autofocus]")!;
    const field = kind === "task" ? "a task title" : "fragment text";
    input.setCustomValidity(text ? "" : `Enter ${field}.`);
    if (!form.reportValidity() || this.busy || !this.db) { return; }
    if (draft.projectId && !this.projects.some((project) => project._key === draft.projectId)) {
      this.message = "Choose an available project or No project.";
      this.render(); return;
    }
    this.busy = true;
    this.message = "";
    this.render();
    try {
      const key = crypto.randomUUID();
      const fields = { projectId: draft.projectId, createdAt: new Date().toISOString() };
      if (kind === "task") {
        await this.db.table("tasks").set(key, { ...fields, title: text,
          description: draft.description, status: "todo" });
      } else {
        await this.db.table("fragments").set(key, { ...fields, text, archived: false });
      }
      if (!this.isConnected) { return; }
      delete this.drafts[kind];
      this.dialog?.close();
      this.notice = kind === "task" ? "Task added." : "Fragment added.";
      clearTimeout(this.stopNotice);
      this.stopNotice = window.setTimeout(() => { this.notice = ""; this.render(); }, 2500);
      const project = this.getAttribute("project-key");
      const scope = draft.projectId ? `/projects/${encodeURIComponent(draft.projectId)}` : "";
      const destination = kind === "fragment" ? `${scope}/fragments` : scope || "/";
      if ((project && project !== draft.projectId) || kind !== this.getAttribute("kind") ||
        /\/(?:details|search|projects)$/.test(location.pathname)) {
        goTo(destination);
      }
    } catch (error) {
      this.message = `Could not add ${kind}: ${String(error)}. Your draft is kept.`;
    }
    finally { this.busy = false; if (this.isConnected) { this.render(); } }
  };

  private render() {
    const draft = this.draft;
    const updateText = (event: Event) => {
      const input = event.target as HTMLInputElement | HTMLTextAreaElement;
      draft.text = input.value;
      input.setCustomValidity("");
    };
    render(html`<dialog class="quick-add" aria-labelledby="quick-add-title"
      @close=${this.stopTrackingViewport}
      @cancel=${(event: Event) => { if (this.busy) { event.preventDefault(); } }}>
      <div class="quick-add-heading"><h2 id="quick-add-title">Quick add</h2>
        <button type="button" class="quiet-action" ?disabled=${this.busy}
          @click=${() => this.dialog?.close()}>Close ×</button></div>
      <form class="stack" data-gap="4" @submit=${(event: SubmitEvent) => void this.create(event)}
        @keydown=${(event: KeyboardEvent) => {
          if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !event.isComposing) {
            event.preventDefault(); (event.currentTarget as HTMLFormElement).requestSubmit();
          }
        }}>
        <fieldset ?disabled=${this.busy} class="capture-fields stack" data-gap="3">
          <label class="field">Type<select .value=${live(this.kind)} @change=${(event: Event) => {
            this.selectKind((event.target as HTMLSelectElement).value as Kind);
          }}>
            <option value="task">Task</option><option value="fragment">Fragment</option>
          </select></label>
          ${this.kind === "task" ? html`
            <label class="field">New task title<input name="title" autofocus required
              autocomplete="off" .value=${live(draft.text)} @input=${updateText}></label>
            <details class="disclosure"><summary>Add description</summary>
              <label class="field">Description (optional)<textarea rows="3" name="description"
                .value=${live(draft.description)} @input=${(event: Event) => {
                  draft.description = (event.target as HTMLTextAreaElement).value;
                }}></textarea></label></details>` : html`
            <label class="field">Fragment text<textarea name="text" autofocus required rows="4"
              .value=${live(draft.text)} @input=${updateText}></textarea></label>`}
          <label class="field">Project<select @change=${(event: Event) => {
            draft.projectId = (event.target as HTMLSelectElement).value;
          }}>
            <option value="" .selected=${!draft.projectId}>No project</option>
            ${draft.projectId && !this.projects.some(({ _key }) => _key === draft.projectId)
              ? html`<option value=${draft.projectId} selected>Unavailable project</option>` : ""}
            ${this.projects.map((project) => html`<option value=${project._key}
              .selected=${project._key === draft.projectId}>${project.title}</option>`)}
          </select></label>
        </fieldset>
        <p class="save-status" role="status" data-error="true">${this.message}</p>
        <div class="form-actions"><button class="button" type="submit"
          ?disabled=${!this.db || this.busy}>
          Add ${this.kind}</button></div>
      </form>
    </dialog><output class="capture-notice" role="status">${this.notice}</output>`, this);
  }
}
