import { MElement } from "@maxhill/web-component-utils";
import { html, render } from "lit-html";
import { playCompletionReward } from "@maxhill/button-sounds/reward";
import { getDB, type DB, type Project } from "../db";
import { taskForm, type TaskInput } from "./task-form";

/** One composer per workspace, retained when its pages change. */
export class MTaskAdd extends MElement {
  static tagName = "m-task-add";
  static observedAttributes = ["project-key"];
  private db?: DB;
  private projects: Project[] = [];
  private projectId = "";
  private expanded = false;
  private busy = false;
  private loaded = false;
  private message = "";
  private unsubscribe?: () => void;
  private observer?: ResizeObserver;
  private formsObserver?: MutationObserver;
  private paused = false;
  private loadVersion = 0;
  private animation?: Animation;
  private keyboard = (navigator as Navigator & {
    virtualKeyboard?: EventTarget & { boundingRect: DOMRectReadOnly };
  }).virtualKeyboard;

  async connectedCallback() {
    this.render();
    this.observer = new ResizeObserver(() => {
      document.documentElement.style.setProperty("--task-add-height",
        `${this.getBoundingClientRect().height}px`);
    });
    this.observer.observe(this);
    this.formsObserver = new MutationObserver(this.checkForms);
    this.formsObserver.observe(document.getElementById("app")!, {
      childList: true, subtree: true, attributes: true, attributeFilter: ["open", "hidden"],
    });
    this.checkForms();
    window.visualViewport?.addEventListener("resize", this.position);
    window.visualViewport?.addEventListener("scroll", this.position);
    window.addEventListener("resize", this.position);
    this.keyboard?.addEventListener("geometrychange", this.position);
    this.position();
    try {
      this.db = await getDB();
      if (!this.isConnected) { return; }
      this.unsubscribe = this.db.subscribe(() => void this.load());
      await this.load();
    } catch (error) { this.message = `Could not open tasks: ${String(error)}`; this.render(); }
  }

  disconnectedCallback() {
    this.unsubscribe?.();
    this.observer?.disconnect();
    this.formsObserver?.disconnect();
    this.animation?.cancel();
    window.visualViewport?.removeEventListener("resize", this.position);
    window.visualViewport?.removeEventListener("scroll", this.position);
    window.removeEventListener("resize", this.position);
    this.keyboard?.removeEventListener("geometrychange", this.position);
    document.documentElement.style.removeProperty("--task-add-height");
    document.documentElement.style.removeProperty("--task-add-offset");
    this.loadVersion++;
  }

  attributeChangedCallback() {
    // Navigation must not silently move a task that is already being drafted.
    if (this.expanded || this.querySelector<HTMLInputElement>("input[name=title]")?.value) {
      return;
    }
    this.projectId = this.getAttribute("project-key") ?? "";
    if (this.isConnected) { this.render(); }
  }

  private position = () => {
    const viewport = window.visualViewport;
    // Zoom is not a keyboard. resizes-content browsers already have offset zero.
    const offset = viewport && viewport.scale === 1
      ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0;
    document.documentElement.style.setProperty("--task-add-offset", `${offset}px`);
    this.style.setProperty("--task-add-viewport", `${viewport?.height ?? window.innerHeight}px`);
    this.toggleAttribute("keyboard-open",
      offset > 0 || (this.keyboard?.boundingRect.height ?? 0) > 0);
  };

  private async load() {
    const version = ++this.loadVersion;
    const projects: Project[] = [];
    for await (const project of this.db!.table("projects").index("byCreatedAt").query()) {
      projects.push(project);
    }
    if (!this.isConnected || version !== this.loadVersion) { return; }
    this.projects = projects.sort((a, b) => a.title.localeCompare(b.title));
    this.loaded = true;
    this.render();
  }

  private focusTitle = () => {
    this.finishEditing();
    this.querySelector<HTMLInputElement>("input[name=title]")?.focus({ preventScroll: true });
  };

  private checkForms = () => {
    const paused = [...document.querySelectorAll<HTMLFormElement>(
      "m-projects-page .project-form, m-task-page .task-form")]
      .some((form) => form.checkVisibility());
    if (paused === this.paused) { return; }
    this.paused = paused;
    this.render();
  };

  private finishEditing = () => {
    if (!this.paused) { return; }
    const taskBack = document.querySelector<HTMLAnchorElement>("m-task-page .page-back");
    if (taskBack) {
      taskBack.click();
      requestAnimationFrame(() => this.focusTitle());
      return;
    }
    document.querySelectorAll<HTMLDetailsElement>(".project-edit[open]")
      .forEach((details) => { details.open = false; });
    const close = document.querySelector<HTMLButtonElement>("[data-close-project]");
    if (close?.getClientRects().length) { close.click(); }
    else if (document.querySelector(".project-form")?.checkVisibility()) {
      document.querySelector<HTMLAnchorElement>(".workspace-tabs a[href='/']")?.click();
    }
    this.paused = false;
    this.render();
  };

  private toggle = () => {
    const height = this.getBoundingClientRect().height;
    this.animation?.cancel();
    this.expanded = !this.expanded;
    this.render();
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const offset = this.expanded ? this.getBoundingClientRect().height - height : 0;
      this.animation = this.querySelector(".task-add-shell")!.animate([
        { transform: `translateY(${offset}px)`, opacity: 0.6 },
        { transform: "translateY(0)", opacity: 1 },
      ], { duration: 180, easing: "ease-out" });
    }
    this.focusTitle();
  };

  private keydown = (event: KeyboardEvent) => {
    if (event.isComposing || event.defaultPrevented) { return; }
    if (event.key === "Escape") {
      event.preventDefault();
      if (this.expanded) { this.toggle(); }
      else { (document.activeElement as HTMLElement)?.blur(); }
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      this.querySelector("form")?.requestSubmit();
    }
  };

  private clear = () => {
    this.querySelector("form")?.reset();
    this.querySelector<HTMLElement & { selectFirst(): void }>("m-combobox")?.selectFirst();
    this.querySelector<HTMLInputElement>("input[name=title]")?.setCustomValidity("");
    this.message = "";
    this.render();
    this.focusTitle();
  };

  private create = async (input: TaskInput) => {
    if (!this.db || !this.loaded || this.busy) { return; }
    if (input.projectId && !this.projects.some((project) => project._key === input.projectId)) {
      this.message = "Choose an available project or No project.";
      this.render(); return;
    }
    this.busy = true;
    this.render();
    try {
      await this.db.table("tasks").set(crypto.randomUUID(), {
        ...input, createdAt: new Date().toISOString(),
      });
      if (!this.isConnected) { return; }
      if (input.status === "done") { playCompletionReward(); }
      this.clear();
      if (this.expanded) { this.toggle(); }
      this.message = "Task added.";
    } catch (error) { this.message = `Could not create task: ${String(error)}`; }
    finally { this.busy = false; if (this.isConnected) { this.render(); } }
  };

  private render() {
    const project = this.projects.find((item) => item._key === this.projectId);
    render(html`<section class="task-add-shell" aria-label="Add a task" @keydown=${this.keydown}>
      <div ?hidden=${this.paused}>${taskForm({
        busy: this.busy || !this.loaded, onSubmit: (input) => void this.create(input),
        onClear: this.clear, add: {
          expanded: this.expanded, projects: this.projects, projectId: this.projectId,
          onToggle: this.toggle,
          onProject: (projectId) => { this.projectId = projectId; this.render(); },
        } })}</div>
      ${this.paused ? html`<div class="composer-paused"><span>Editing details</span>
        <button type="button" class="button"
          data-variant="secondary" @click=${this.focusTitle}>Write a task</button></div>` : ""}
      <div class="task-add-readout" ?hidden=${this.paused}>
        <span>${project?.title ?? (this.projectId ? "Unavailable project" : "")}</span>
        <span class="save-status" role="status" data-error=${this.message.startsWith("Could not")
          || this.message.startsWith("Choose")}>${this.message}</span>
      </div>
      <m-command data-label="New task" data-group="Tasks" data-keywords="add create"></m-command>
    </section>`, this);
    const command = this.querySelector<HTMLElement & { customCommand: () => void }>("m-command");
    if (command) { command.customCommand = this.focusTitle; }
  }
}
