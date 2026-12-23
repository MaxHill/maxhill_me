import {
  contentPath,
  listTenants,
  tenantInPath,
  type AppAuth,
  type Tenant,
  type TenantData,
} from "./tenant-data";

/** Ordinary app UI, outside SyncDB. Login and choosing a workspace never transfer data. */
export class TenantControls {
  constructor(
    private readonly options: { auth: AppAuth; issuer: string; data: TenantData<any> },
  ) {}

  private navigate(path: string, replace = false): void {
    history[replace ? "replaceState" : "pushState"]({}, "", path);
    dispatchEvent(new PopStateEvent("popstate"));
  }

  private button(label: string, action: () => void): HTMLButtonElement {
    const node = document.createElement("button");
    node.type = "button";
    node.className = "button";
    node.dataset.variant = "secondary";
    node.textContent = label;
    node.addEventListener("click", action);
    return node;
  }

  private panel(): HTMLElement {
    const node = document.createElement("section");
    node.className = "stack";
    node.dataset.gap = "4";
    node.style.padding = "var(--body-margin)";
    return node;
  }

  private renderChoices(node: HTMLElement, tenants: Tenant[]): void {
    const title = document.createElement("h1");
    title.textContent = "Choose a tenant";
    node.append(title);
    if (!tenants.length) {
      node.append(
        document.createTextNode("No tenant access. Ask an administrator to add you."),
      );
    }
    for (const tenant of tenants) {
      node.append(
        this.button(`${tenant.name} (${tenant.id})`, () =>
          this.navigate(`/t/${encodeURIComponent(tenant.id)}`),
        ),
      );
    }
  }

  private transferForm(tenants: Tenant[], status: HTMLElement): HTMLFormElement {
    const form = document.createElement("form");
    form.className = "stack";
    form.dataset.gap = "2";
    const label = document.createElement("label");
    label.textContent = "Add local work to tenant";
    label.style.display = "grid";
    label.style.gap = "var(--size-2)";
    label.style.gridTemplateColumns = "minmax(0, 1fr)";
    const select = document.createElement("select");
    select.name = "tenantId";
    select.required = true;
    select.style.maxInlineSize = "100%";
    select.style.inlineSize = "100%";
    select.style.minInlineSize = "0";
    for (const tenant of tenants) {
      const option = document.createElement("option");
      option.value = tenant.id;
      option.textContent = `${tenant.name} (${tenant.id})`;
      select.append(option);
    }
    select.value = tenantInPath() ?? tenants[0]!.id;
    label.append(select);
    const submit = document.createElement("button");
    submit.type = "submit";
    submit.className = "button";
    submit.textContent = "Add local work";
    const hint = document.createElement("p");
    hint.textContent =
      "Copies saved objects; source remains separate. Later local edits are not included.";
    form.append(label, hint, submit);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      submit.disabled = true;
      status.textContent = "Adding saved local objects…";
      void this.options.data
        .addLocalWork(select.value)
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

  private async tools(tenants: Tenant[]): Promise<HTMLElement> {
    const node = this.panel();
    node.setAttribute("aria-label", "Workspace and local work");
    const text = document.createElement("p"),
      tenant = tenantInPath();
    text.textContent = tenant
      ? `Tenant: ${tenants.find((t) => t.id === tenant)?.name ?? tenant}`
      : "Local work · only on this device";
    const details = document.createElement("details"),
      summary = document.createElement("summary");
    summary.textContent = "Workspace and local work";
    const actions = document.createElement("div");
    actions.className = "stack";
    actions.dataset.gap = "3";
    actions.append(
      this.button("Choose tenant", () => this.navigate("/")),
      this.button("Open local work", () => this.navigate("/local")),
    );
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    status.textContent = this.options.data.status;
    this.options.data.onStatus = (message) => {
      status.textContent = message;
    };
    if ((await this.options.auth.getStoredUserID()) && tenants.length) {
      actions.append(this.transferForm(tenants, status));
    }
    if (!tenant) {
      actions.append(
        this.button("Discard local work", () => {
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
        }),
      );
    }
    details.append(summary, actions);
    node.append(text, details, status);
    return node;
  }

  async prepare(path: string): Promise<{ path: string | null; controls: HTMLElement }> {
    if (path === "/callback") {
      return { path, controls: document.createElement("span") };
    }
    const tenantId = tenantInPath(path),
      signedIn = await this.options.auth.getStoredUserID();
    let tenants: Tenant[] = [],
      error: unknown;
    if (signedIn) {
      try {
        tenants = await listTenants(this.options.auth, this.options.issuer);
      } catch (failure) {
        error = failure;
      }
    }
    if (signedIn && !tenantId && !path.startsWith("/local") && !error) {
      if (tenants.length === 1) {
        this.navigate(`/t/${encodeURIComponent(tenants[0]!.id)}`, true);
        return { path: null, controls: document.createElement("span") };
      }
      const node = await this.tools(tenants);
      this.renderChoices(node, tenants);
      return { path: null, controls: node };
    }
    const node = await this.tools(tenants);
    if (error) {
      const message = document.createElement("p");
      message.setAttribute("role", "status");
      message.textContent = String(error);
      node.append(
        message,
        this.button("Retry tenant list", () => dispatchEvent(new PopStateEvent("popstate"))),
      );
    }
    if (tenantId && !signedIn) {
      node.append(
        document.createTextNode("Sign in to open this tenant. You can still edit local work."),
      );
      return { path: null, controls: node };
    }
    if (tenantId && !error && !tenants.some((t) => t.id === tenantId)) {
      node.append(
        document.createTextNode("Tenant access denied. Local data has not been deleted."),
      );
      return { path: null, controls: node };
    }
    return { path: contentPath(path), controls: node };
  }
}
