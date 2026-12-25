import styles from "./app-menu.css?inline";

/** Shared app-menu shell. Light DOM keeps the existing theme/auth installers working. */
export class AppMenu extends HTMLElement {
  static tagName = "m-app-menu";

  connectedCallback(): void {
    if (this.querySelector("[data-menu-trigger]")) {
      return;
    }
    const navigation = this.querySelector<HTMLTemplateElement>(
      "template[data-menu-navigation]",
    );
    const extra = this.querySelector<HTMLTemplateElement>("template[data-menu-extra]");
    this.id ||= `app-menu-${crypto.randomUUID()}`;
    this.innerHTML = `
      <button type="button" class="app-menu-trigger" data-menu-trigger
        id="${this.id}-trigger" popovertarget="${this.id}-panel"
        aria-label="Open menu" aria-haspopup="dialog">
        Menu <span aria-hidden="true">▾</span></button>
      <m-popover-menu id="${this.id}-panel" popover="auto" anchor="${this.id}-trigger"
        role="dialog" aria-label="App menu">
        <div class="menu-section" data-workspace></div>
        <div class="menu-section" data-local-work></div>
        <div class="menu-section" data-menu-nav hidden>
          <h3 class="menu-title">Navigation</h3>
        </div>
        <div class="menu-section">
          <h3 class="menu-title">Account</h3><div class="auth-status"></div>
        </div>
        <div class="menu-section">
          <h3 class="menu-title">Theme</h3>
          <form class="theme-switcher" data-target="html" data-persist="true">
            <m-listbox variant="simple" name="theme" aria-label="Theme">
              <m-option value="system">
                <span class="theme-swatch" data-swatch="system" aria-hidden="true"></span>System
              </m-option>
              <m-option value="light">
                <span class="theme-swatch" data-swatch="light" aria-hidden="true"></span>Light
              </m-option>
              <m-option value="dark">
                <span class="theme-swatch" data-swatch="dark" aria-hidden="true"></span>Dark
              </m-option>
            </m-listbox>
          </form>
        </div>
      </m-popover-menu>`;
    const style = document.createElement("style");
    style.textContent = styles;
    this.prepend(style);
    if (navigation) {
      const section = this.querySelector<HTMLElement>("[data-menu-nav]")!;
      section.hidden = false;
      section.append(navigation.content.cloneNode(true));
    }
    if (extra) {
      this.panel.append(extra.content.cloneNode(true));
    }
    this.panel.addEventListener("toggle", (event) => {
      if (
        (event as ToggleEvent).newState === "open" &&
        !this.panel.contains(document.activeElement)
      ) {
        this.panel.querySelector<HTMLElement>("[data-workspace-trigger], button")?.focus();
      }
    });
    this.panel.addEventListener("click", (event) => {
      if ((event.target as Element).closest(".auth-status button")) {
        this.close();
      }
    });
  }

  get panel(): HTMLElement {
    return this.querySelector<HTMLElement>("m-popover-menu")!;
  }

  open(): void {
    if (!this.panel.matches(":popover-open")) {
      this.panel.showPopover();
    }
  }

  close(): void {
    if (!this.panel.matches(":popover-open")) {
      return;
    }
    this.panel.hidePopover();
    this.querySelector<HTMLElement>("[data-menu-trigger]")!.focus();
  }
}

if (!customElements.get(AppMenu.tagName)) {
  customElements.define(AppMenu.tagName, AppMenu);
}
