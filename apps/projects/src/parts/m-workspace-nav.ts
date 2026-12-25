import { MElement } from "@maxhill/web-component-utils";
import { html, render } from "lit-html";
import { getDB, type Project } from "../db";

/** Workspace navigation stays mounted alongside the composer. */
export class MWorkspaceNav extends MElement {
  static tagName = "m-workspace-nav";
  static observedAttributes = ["path"];
  private projects: Project[] = [];
  private unsubscribe?: () => void;
  private version = 0;
  private mobile = matchMedia("(max-width: 50rem)");
  private toggle: HTMLButtonElement | undefined;

  attributeChangedCallback() { this.close(false); this.render(); }
  async connectedCallback() {
    this.render();
    this.toggle = document.querySelector<HTMLButtonElement>(".navigation-toggle") ?? undefined;
    this.toggle?.addEventListener("click", this.open);
    this.mobile.addEventListener("change", this.layout);
    this.layout();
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
        this.projects = projects.sort((a, b) => a.title.localeCompare(b.title));
        this.render();
      };
      this.unsubscribe = db.subscribe(() => void load());
      await load();
    } catch { /* Pages report database failures; navigation remains usable. */ }
  }
  disconnectedCallback() {
    this.close(false);
    this.unsubscribe?.(); this.version++;
    this.toggle?.removeEventListener("click", this.open);
    this.mobile.removeEventListener("change", this.layout);
  }
  private open = () => {
    if (!this.mobile.matches) { return; }
    this.querySelector<HTMLDialogElement>("dialog")?.showModal();
    this.toggle?.setAttribute("aria-expanded", "true");
    document.documentElement.classList.add("navigation-open");
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      this.querySelector("dialog")?.animate([
        { transform: "translateX(-100%)" }, { transform: "translateX(0)" },
      ], { duration: 180, easing: "ease-out" });
    }
  };
  private close = (restore = true) => {
    const dialog = this.querySelector<HTMLDialogElement>("dialog");
    if (!dialog?.open || !this.mobile.matches) { return; }
    dialog.close();
    this.toggle?.setAttribute("aria-expanded", "false");
    document.documentElement.classList.remove("navigation-open");
    if (restore) { this.toggle?.focus(); }
  };
  private layout = () => {
    const dialog = this.querySelector<HTMLDialogElement>("dialog");
    if (!dialog) { return; }
    dialog.close();
    document.documentElement.classList.remove("navigation-open");
    this.toggle?.setAttribute("aria-expanded", "false");
    if (!this.mobile.matches) { dialog.show(); }
  };
  private keydown = (event: KeyboardEvent) => {
    if (!this.mobile.matches || event.key !== "Tab") { return; }
    const items = [...this.querySelectorAll<HTMLElement>("button, a, summary")]
      .filter((item) => item.checkVisibility());
    const first = items[0];
    const last = items.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault(); last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault(); first?.focus();
    }
  };
  private render() {
    const path = this.getAttribute("path") ?? "/";
    render(html`<dialog id="workspace-navigation" class="navigation-drawer"
      aria-label="Navigation" @keydown=${this.keydown} @cancel=${(event: Event) => {
        event.preventDefault(); this.close();
      }} @click=${(event: MouseEvent) => {
        const dialog = event.currentTarget as HTMLDialogElement;
        const rect = dialog.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right
          || event.clientY < rect.top || event.clientY > rect.bottom) { this.close(); }
        else if ((event.target as Element).closest("a")) { this.close(false); }
      }}><nav class="workspace-rail" aria-label="Workspace pages">
      <button class="icon-button navigation-close" type="button" aria-label="Close navigation"
        autofocus @click=${() => this.close()}>✕</button>
      <div class="workspace-tabs">
        <a href="/" aria-current=${path === "/" ? "page" : "false"}>
          <span aria-hidden="true">◎</span> All tasks</a>
      </div>
      <details class="rail-projects" open>
        <summary class="rail-label">Projects <span>${this.projects.length}</span></summary>
        <div class="rail-project-list">${this.projects.map((project) => html`
          <a href=${`/projects/${project._key}`}
            aria-current=${path === `/projects/${project._key}` ? "page" : "false"}>
            <span>${project.title}</span></a>`)}</div>
        <a class="manage-projects" href="/projects"
          aria-current=${path === "/projects" ? "page" : "false"}>Manage projects</a>
      </details>
    </nav></dialog>`, this);
  }
}
