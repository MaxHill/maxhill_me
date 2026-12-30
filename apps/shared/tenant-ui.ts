import { AppMenu } from "./app-menu";
import {
  contentPath,
  listTenants,
  tenantInPath,
  type AppAuth,
  type Tenant,
  type TenantData,
} from "./tenant-data";

/** App-owned workspace selection and local-work actions inside the shared menu. */
export class TenantControls {
  private version = 0;

  constructor(
    private readonly options: { auth: AppAuth; issuer: string; data: TenantData<any> },
  ) {}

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

  private transferForm(tenants: Tenant[], status: HTMLElement): HTMLFormElement {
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
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      submit.disabled = true;
      status.textContent = "Adding saved local objects…";
      void this.options.data
        .addLocalWork(String(new FormData(form).get("tenantId")))
        .then((message) => {
          status.textContent = message;
        })
        .catch((error) => {
          status.textContent = `${String(error)}. Local work is retained; retry to confirm upload.`;
        })
        .finally(() => {
          submit.disabled = false;
        });
    });
    return form;
  }

  private updateMenu(
    tenants: Tenant[], signedIn: boolean, hasLocalWork: boolean, tenantId?: string,
  ): HTMLElement {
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
      .replaceChildren(title, ...this.workspacePicker(tenants, signedIn, tenantId));
    const status = document.createElement("p");
    status.className = "tenant-menu-status";
    status.setAttribute("role", "status");
    this.options.data.onStatus = (message) => {
      status.textContent = notice.textContent = message;
      controls.hidden = !message && controls.childElementCount === 1;
    };
    this.options.data.onStatus(this.options.data.status);
    const local = this.menu.querySelector<HTMLElement>("[data-local-work]")!;
    local.replaceChildren();
    const localTitle = document.createElement("h3");
    localTitle.className = "menu-title";
    localTitle.textContent = "Local work";
    local.append(localTitle);
    if (signedIn && tenants.length && hasLocalWork) {
      const form = this.transferForm(tenants, status);
      form.hidden = true;
      form.id = `${this.menu.id}-transfer`;
      const add = this.button("Add local work…", () => {
        form.hidden = !form.hidden;
        add.setAttribute("aria-expanded", String(!form.hidden));
        if (!form.hidden) {
          form.querySelector<HTMLElement>("m-listbox")!.focus();
        }
      });
      add.setAttribute("aria-expanded", "false");
      add.setAttribute("aria-controls", form.id);
      local.append(add, form);
    }
    if (!signedIn) {
      local.append(this.discardButton(status));
    }
    local.append(status);
    local.hidden = local.childElementCount === 2 && !status.textContent;
    return controls;
  }

  private discardButton(status: HTMLElement): HTMLButtonElement {
    const button = this.button("Discard local work", () => {
      if (
        !confirm(
          "Discard saved local work on this device? Never-uploaded work cannot be recovered.",
        )
      ) {
        return;
      }
      void this.options.data
        .discardLocalWork()
        .then(() => {
          status.textContent = "Local work discarded on this device.";
        })
        .catch((error) => {
          status.textContent = String(error);
        });
    });
    button.dataset.destructive = "";
    return button;
  }

  async prepare(path: string): Promise<{ path: string | null; controls: HTMLElement }> {
    const version = ++this.version;
    if (path === "/callback") {
      return { path, controls: document.createElement("span") };
    }
    const tenantId = tenantInPath(path);
    const signedIn = await this.options.auth.getStoredUserID();
    let tenants: Tenant[] = [],
      error: unknown,
      hasLocalWork = false;
    if (signedIn) {
      try {
        tenants = await listTenants(this.options.auth, this.options.issuer);
      } catch (failure) {
        error = failure;
      }
      if (tenants.length) {
        try {
          hasLocalWork = await this.options.data.hasLocalWork();
        } catch (failure) {
          this.options.data.status = `Local work retained; source unreadable. ${String(failure)}`;
        }
      }
    }
    if (version !== this.version) {
      return { path: null, controls: document.createElement("span") };
    }
    const controls = this.updateMenu(tenants, !!signedIn, hasLocalWork, tenantId);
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
      return { path: null, controls };
    }
    if (error) {
      message(String(error));
      const retry = this.button("Retry tenant list", () =>
        dispatchEvent(new PopStateEvent("popstate")),
      );
      retry.className = "button";
      controls.append(retry);
      if (signedIn && !tenantId) {
        return { path: null, controls };
      }
    }
    if (tenantId && !signedIn) {
      message("Sign in to open this tenant. You can still edit local work.");
      return { path: null, controls };
    }
    if (tenantId && !error && !tenants.some((t) => t.id === tenantId)) {
      message("Tenant access denied. Local data has not been deleted.");
      return { path: null, controls };
    }
    return { path: contentPath(path), controls };
  }
}
