import { AppMenu } from "./app-menu";
import {
  contentPath,
  listTenants,
  tenantInPath,
  type AppAuth,
  type Scope,
  type Tenant,
  type TenantData,
} from "./tenant-data";

/** App-owned workspace selection and local-work actions inside the shared menu. */
export class TenantControls {
  private version = 0;
  private unsubscribeStatus: (() => void) | undefined;
  private stopSync: (() => void) | undefined;
  private readonly unsubscribeAuth: () => void;

  /** Tie route freshness to auth so pending menu work cannot survive an account change. */
  constructor(
    private readonly options: { auth: AppAuth; issuer: string; data: TenantData<any> },
  ) {
    // Invalidate synchronously, before a router's deferred auth remount can render a new account.
    this.unsubscribeAuth = options.auth.onAuthChange(() => this.invalidate());
  }

  /** Retire this preparation and detach its scope observer before another route takes over. */
  private invalidate(): void {
    this.version++;
    this.unsubscribeStatus?.();
    this.unsubscribeStatus = undefined;
    this.stopSync?.();
    this.stopSync = undefined;
  }

  /** Release route and auth listeners when this owner is removed, including in test fixtures. */
  dispose(): void {
    this.invalidate();
    this.unsubscribeAuth();
  }

  private get menu(): AppMenu {
    return document.querySelector<AppMenu>(AppMenu.tagName)!;
  }

  private navigate(path: string, replace = false): void {
    this.menu.close();
    history[replace ? "replaceState" : "pushState"]({}, "", path);
    dispatchEvent(new PopStateEvent("popstate"));
  }

  private button(label: string, action: () => void): HTMLButtonElement {
    const node = document.createElement("button");
    node.type = "button";
    node.className = "menu-action";
    node.textContent = label;
    node.addEventListener("click", action);
    return node;
  }

  private openWorkspace(): void {
    this.menu.open();
    const button = this.menu.querySelector<HTMLButtonElement>("[data-workspace-trigger]")!;
    if (button.getAttribute("aria-expanded") !== "true") {
      button.click();
    }
  }

  private workspacePicker(tenants: Tenant[], signedIn: boolean, tenantId?: string): HTMLElement[] {
    const current = tenantId ?? (signedIn ? undefined : "local");
    const name = tenants.find((t) => t.id === tenantId)?.name ?? tenantId ??
      (signedIn ? "Choose workspace" : "Local work");
    const choices = document.createElement("div");
    choices.id = `${this.menu.id}-workspaces`;
    choices.className = "workspace-options";
    choices.hidden = true;
    choices.innerHTML =
      '<m-listbox variant="simple" mode="single-focus" aria-label="Workspace"></m-listbox>';
    const list = choices.querySelector<HTMLElement>("m-listbox")!;
    const entries = [
      ...(!signedIn ? [{ id: "local", name: "Local work", detail: "Only on this device" }] : []),
      ...tenants.map((t) => ({
        ...t,
        detail: tenants.filter((other) => other.name === t.name).length > 1 ? t.id : "",
      })),
    ];
    for (const entry of entries) {
      const option = document.createElement("m-option");
      option.setAttribute("value", entry.id);
      option.toggleAttribute("selected", entry.id === current);
      option.append(document.createTextNode(entry.name));
      if (entry.detail) {
        const detail = document.createElement("small");
        detail.textContent = entry.detail;
        option.append(detail);
      }
      list.append(option);
    }
    list.addEventListener("m-listbox-focus-change", (event) => {
      const option = (event as CustomEvent<{ option: HTMLElement | null }>).detail.option;
      option?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    const button = this.button(name, () => {
      choices.hidden = !choices.hidden;
      button.setAttribute("aria-expanded", String(!choices.hidden));
      if (!choices.hidden) {
        list.focus();
        const selected = list.querySelector<HTMLElement>("m-option[selected]");
        if (selected) {
          (list as HTMLElement & { setFocus(option: HTMLElement): void }).setFocus(selected);
        }
      }
    });
    button.className = "workspace-picker";
    button.dataset.workspaceTrigger = "";
    button.setAttribute("aria-label", `Switch workspace, current workspace ${name}`);
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-controls", choices.id);
    button.insertAdjacentHTML("beforeend", '<span aria-hidden="true">▾</span>');
    list.addEventListener("m-listbox-select", (event) => {
      const value = (event as CustomEvent<{ option: { value: string } }>).detail.option.value;
      this.navigate(value === "local" ? "/local" : `/t/${encodeURIComponent(value)}`);
    });
    choices.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      choices.hidden = true;
      button.setAttribute("aria-expanded", "false");
      button.focus();
    }, true);
    return [button, choices];
  }

  /** Copy guest work to an explicit tenant and show results only for the current route. */
  private transferForm(
    tenants: Tenant[], status: HTMLElement, isCurrent: () => boolean,
  ): HTMLFormElement {
    const form = document.createElement("form");
    form.className = "tenant-transfer";
    const list = document.createElement("m-listbox");
    list.setAttribute("label", "Destination workspace");
    list.setAttribute("name", "tenantId");
    list.setAttribute("mode", "single-focus");
    list.setAttribute("required", "");
    const current = tenantInPath() ?? tenants[0]!.id;
    for (const tenant of tenants) {
      const option = document.createElement("m-option");
      option.setAttribute("value", tenant.id);
      option.toggleAttribute("selected", tenant.id === current);
      option.textContent = tenant.name;
      if (tenants.filter((t) => t.name === tenant.name).length > 1) {
        option.textContent += ` (${tenant.id})`;
      }
      list.append(option);
    }
    list.addEventListener("m-listbox-focus-change", (event) => {
      const option = (event as CustomEvent<{ option: HTMLElement | null }>).detail.option;
      option?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    const submit = document.createElement("button");
    submit.textContent = "Add local work";
    submit.type = "submit";
    submit.className = "button";
    const hint = document.createElement("p");
    hint.textContent =
      "Copies saved objects; source remains separate. Later local edits are not included.";
    form.append(list, hint, submit);
    // Ignore stale or duplicate submissions so only one transfer updates these controls at a time.
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!isCurrent() || submit.disabled) { return; }
      submit.disabled = true;
      status.textContent = "Adding saved local objects…";
      void this.options.data
        .addLocalWork(String(new FormData(form).get("tenantId")))
        // A completed transfer belongs to this route, not whichever workspace replaces it later.
        .then((message) => {
          if (isCurrent()) { status.textContent = message; }
        })
        // Keep retry guidance local to the initiating route and retain the guest copy on failure.
        .catch((error) => {
          if (isCurrent()) {
            status.textContent =
              `${String(error)}. Local work is retained; retry to confirm upload.`;
          }
        })
        // Re-enable only a still-current form; retired controls must not appear usable again.
        .finally(() => {
          if (isCurrent()) { submit.disabled = false; }
        });
    });
    return form;
  }

  /** Separate scoped notices from action results so sync recovery cannot erase other errors. */
  private updateMenu(context: {
    tenants: Tenant[]; signedIn: boolean;
    tenantId: string | undefined;
    scope: Scope | undefined; isCurrent: () => boolean;
  }): HTMLElement {
    const { tenants, signedIn, scope, isCurrent } = context;
    let sourceError = "";
    const controls = document.createElement("section");
    controls.className = "tenant-notice";
    const notice = document.createElement("p");
    notice.setAttribute("role", "status");
    controls.append(notice);
    const title = document.createElement("h3");
    title.className = "menu-title";
    title.textContent = "Workspace";
    this.menu
      .querySelector("[data-workspace]")!
      .replaceChildren(title, ...this.workspacePicker(tenants, signedIn, context.tenantId));
    const status = document.createElement("p");
    status.className = "tenant-menu-status";
    status.setAttribute("role", "status");
    const healthStatus = status.cloneNode() as HTMLElement;
    const local = this.menu.querySelector<HTMLElement>("[data-local-work]")!;
    local.replaceChildren();
    const localTitle = document.createElement("h3");
    localTitle.className = "menu-title";
    localTitle.textContent = "Local work";
    local.append(localTitle);
    if (!signedIn) {
      local.append(this.discardButton(status, isCurrent));
    }
    local.append(healthStatus, status);
    let hasActions = local.childElementCount > 3;
    // Replace only sync health, preserving source-read errors and any in-progress action message.
    const updateHealth = (message: string) => {
      if (!isCurrent()) { return; }
      healthStatus.textContent = notice.textContent =
        [sourceError, message].filter(Boolean).join(" ");
      controls.hidden = !notice.textContent && controls.childElementCount === 1;
      local.hidden = !hasActions && !healthStatus.textContent;
    };
    updateHealth("");
    if (scope) {
      // Show failures for this scope alone; invalidate() releases this observer on the next route.
      this.unsubscribeStatus = this.options.data.observeSync(scope, (health) => {
        const outcome = health?.outcome;
        updateHealth(outcome?.kind === "blocked" || outcome?.kind === "retryableFailure"
          ? outcome.message : "");
      });
    }
    if (signedIn && tenants.length) {
      // Guest inspection changes menu actions only; it must never hold up route admission.
      void this.localActions(tenants, status, isCurrent).then((actions) => {
        if (!isCurrent() || !actions.length) { return; }
        for (const action of actions) { local.insertBefore(action, healthStatus); }
        hasActions = true;
        local.hidden = false;
      // Preserve unrelated sync and admission notices when the guest source cannot be read.
      }).catch((error) => {
        if (!isCurrent()) { return; }
        sourceError = `Local work retained; source unreadable. ${String(error)}`;
        const outcome = scope ? this.options.data.syncHealth(scope)?.outcome : undefined;
        updateHealth(outcome?.kind === "blocked" || outcome?.kind === "retryableFailure"
          ? outcome.message : "");
      });
    }
    return controls;
  }

  /** Inspect guest storage after admission and build import controls only for a live route. */
  private async localActions(
    tenants: Tenant[], status: HTMLElement, isCurrent: () => boolean,
  ): Promise<HTMLElement[]> {
    if (!await this.options.data.hasLocalWork() || !isCurrent()) { return []; }
    const form = this.transferForm(tenants, status, isCurrent);
    form.hidden = true;
    form.id = `${this.menu.id}-transfer`;
    // Reveal the destination without selecting it or replacing the visible workspace.
    const add = this.button("Add local work…", () => {
      form.hidden = !form.hidden;
      add.setAttribute("aria-expanded", String(!form.hidden));
      if (!form.hidden) { form.querySelector<HTMLElement>("m-listbox")!.focus(); }
    });
    add.setAttribute("aria-expanded", "false");
    add.setAttribute("aria-controls", form.id);
    return [add, form];
  }

  /** Keep confirmed guest-data discard, suppressing its results after route changes. */
  private discardButton(status: HTMLElement, isCurrent: () => boolean): HTMLButtonElement {
    // Require confirmation on the live route before deleting the separate local copy.
    const button = this.button("Discard local work", () => {
      if (!isCurrent()) { return; }
      if (
        !confirm(
          "Discard saved local work on this device? Never-uploaded work cannot be recovered.",
        )
      ) {
        return;
      }
      void this.options.data
        .discardLocalWork()
        // Do not let a completed deletion change notices for a subsequently selected workspace.
        .then(() => {
          if (isCurrent()) { status.textContent = "Local work discarded on this device."; }
        })
        // Report storage errors only beside the discard action that initiated the write.
        .catch((error) => {
          if (isCurrent()) { status.textContent = String(error); }
        });
    });
    button.dataset.destructive = "";
    return button;
  }

  /** Resolve membership and menu state with a freshness token the router checks before render. */
  async prepare(path: string): Promise<{
    path: string | null; controls: HTMLElement; isCurrent: () => boolean;
  }> {
    this.invalidate();
    const version = this.version;
    // Hand the same generation check to async controls and the router's later rendering work.
    const isCurrent = () => version === this.version;
    const stale = { path: null, controls: document.createElement("span"), isCurrent };
    if (path === "/callback") {
      return { ...stale, path };
    }
    const tenantId = tenantInPath(path);
    const signedIn = await this.options.auth.getStoredUserID();
    if (!isCurrent()) { return stale; }
    const scope = signedIn && tenantId ? { userId: signedIn, tenantId } : undefined;
    const observed = scope ? this.options.data.syncHealth(scope) : undefined;
    let tenants: Tenant[] = [], error: unknown;
    if (signedIn) {
      try {
        tenants = await listTenants(this.options.auth, this.options.issuer);
      } catch (failure) {
        error = failure;
      }
      if (!isCurrent()) { return stale; }
    }
    if (!isCurrent()) { return stale; }
    // A successful lookup can resume only the specific denial captured before that lookup began.
    if (scope && !error && tenants.some((tenant) => tenant.id === tenantId)) {
      this.options.data.resumeSync(scope, observed);
    }
    const controls = this.updateMenu({
      tenants, signedIn: !!signedIn, tenantId, scope, isCurrent,
    });
    const admitted = this.admit(path, controls, { tenantId, signedIn, tenants, error });
    if (admitted !== null && scope) {
      // Storage readiness is independent; a stale route must never acquire background demand.
      void this.options.data.get(scope.tenantId).then((database) => {
        if (isCurrent()) { this.stopSync = database.keepSynced(); }
      }).catch((failure) => {
        if (!isCurrent()) { return; }
        const notice = document.createElement("p");
        notice.textContent = String(failure);
        controls.append(notice);
        controls.hidden = false;
      });
    }
    return { controls, isCurrent, path: admitted };
  }

  /** Preserve workspace selection, offline admission and denial messages after preparation. */
  private admit(path: string, controls: HTMLElement, context: {
    tenantId: string | undefined; signedIn: string | null; tenants: Tenant[]; error: unknown;
  }): string | null {
    const { tenantId, signedIn, tenants, error } = context;
    // Keep admission guidance visible even when a scope has no sync failure to display.
    const message = (text: string) => {
      const p = document.createElement("p");
      p.textContent = text;
      controls.append(p);
      controls.hidden = false;
    };
    if (signedIn && !tenantId && !error) {
      if (tenants.length === 1) {
        this.navigate(`/t/${encodeURIComponent(tenants[0]!.id)}`, true);
      } else {
        message(
          tenants.length
            ? "Choose a workspace from the menu."
            : "No tenant access. Ask an administrator to add you. Local work is retained.",
        );
        const choose = this.button("Choose workspace", () => this.openWorkspace());
        choose.className = "button";
        controls.append(choose);
      }
      return null;
    }
    if (error) {
      message(String(error));
      // Retry membership through the normal route preparation rather than bypassing its guards.
      const retry = this.button("Retry tenant list", () =>
        dispatchEvent(new PopStateEvent("popstate")),
      );
      retry.className = "button";
      controls.append(retry);
      if (signedIn && !tenantId) {
        return null;
      }
    }
    if (tenantId && !signedIn) {
      message("Sign in to open this tenant. You can still edit local work.");
      return null;
    }
    if (tenantId && !error && !tenants.some((t) => t.id === tenantId)) {
      message("Tenant access denied. Local data has not been deleted.");
      return null;
    }
    return contentPath(path);
  }
}
