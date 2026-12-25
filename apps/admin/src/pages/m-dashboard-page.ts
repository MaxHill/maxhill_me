import { MElement } from "@maxhill/web-component-utils";
import { html, render, type TemplateResult } from "lit-html";
import { authClient } from "../auth";
import { page } from "../parts/page";
import { tenantList, type Tenant } from "../parts/tenants";

const AUTH_URL = import.meta.env.VITE_AUTH_URL || "http://localhost:3002";
const SYNC_URL = import.meta.env.VITE_SYNC_URL || "http://localhost:3001";
const joined = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

type User = { id: string; email: string; createdAt: string };
type Database = { tenantId: string; dbName: string; clients: number };
type Usage = { users: User[]; databases: Database[]; tenants: Tenant[]; roles: string[] };
type Tenants = { tenants: Tenant[]; roles: string[] };
type State =
  | { kind: "loading" }
  | { kind: "signed-out" }
  | { kind: "forbidden" }
  | { kind: "error"; message: string }
  | { kind: "ready"; usage: Usage };

/** GET a JSON endpoint with the admin's token. Throws its status on failure. */
async function getJSON<T>(url: string, token: string): Promise<T> {
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) {
    throw response.status;
  }
  return (await response.json()) as T;
}

async function loadUsage(token: string): Promise<Usage> {
  const [{ users }, { databases }, tenants] = await Promise.all([
    getJSON<{ users: User[] }>(`${AUTH_URL}/admin/users`, token),
    getJSON<{ databases: Database[] }>(`${SYNC_URL}/admin/databases`, token),
    getJSON<Tenants>(`${AUTH_URL}/admin/tenants`, token),
  ]);
  return { users, databases, ...tenants };
}

/** Database scopes reachable through a user's memberships, with historical replica counts. */
function apps(databases: Database[], tenants: Tenant[]): TemplateResult {
  if (databases.length === 0) {
    return html`<span class="muted">No apps yet</span>`;
  }
  return html`${databases.map(
    (database, index) =>
      html`${index > 0 ? html`<span class="muted"> · </span>` : ""}<span
          title=${database.tenantId}
          >${tenants.find((tenant) => tenant.id === database.tenantId)?.name ??
          `Unknown tenant (${database.tenantId})`} / ${database.dbName}</span
        ><span class="muted"> ×${database.clients}</span>`,
  )}`;
}

const refreshIcon = html` <svg
  width="20"
  height="20"
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="2"
  stroke-linecap="square"
  aria-hidden="true"
>
  <path d="M20 12a8 8 0 1 1-2.34-5.66" />
  <path d="M20 4v5h-5" />
</svg>`;

/** Signed-up users and which apps they use. Route: / */
export class MDashboardPage extends MElement {
  static tagName = "m-dashboard-page";

  private state: State = { kind: "loading" };

  connectedCallback() {
    void this.load();
  }

  private load = async () => {
    this.state = { kind: "loading" };
    this.render();
    const token = await authClient.getToken();
    if (!token) {
      this.state = { kind: "signed-out" };
    } else {
      try {
        this.state = { kind: "ready", usage: await loadUsage(token) };
      } catch (error) {
        this.state =
          error === 401
            ? { kind: "signed-out" }
            : error === 403
              ? { kind: "forbidden" }
              : { kind: "error", message: `Could not load usage (${String(error)}).` };
      }
    }
    this.render();
  };

  /** Sends a tenant change to auth, then shows the tenants as auth now has them. */
  private changeTenants = async (method: "POST" | "DELETE", path: string, body?: object) => {
    const token = await authClient.getToken();
    if (this.state.kind !== "ready" || !token) {
      return;
    }
    const usage = this.state.usage;
    try {
      const response = await fetch(`${AUTH_URL}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        ...(body && { body: JSON.stringify(body) }),
      });
      if (!response.ok) {
        throw response.status;
      }
      const tenants = await getJSON<Tenants>(`${AUTH_URL}/admin/tenants`, token);
      this.state = { kind: "ready", usage: { ...usage, ...tenants } };
    } catch (error) {
      const message = `Could not save the tenant change (${String(error)}).`;
      this.state = { kind: "error", message };
    }
    this.render();
  };

  private tenantHandlers = {
    onCreate: (name: string) => void this.changeTenants("POST", "/admin/tenants", { name }),
    onAssign: (tenantId: string, userId: string, role: string) =>
      void this.changeTenants(
        "POST",
        `/admin/tenants/${encodeURIComponent(tenantId)}/members`,
        { userId, role },
      ),
    onRemove: (tenantId: string, userId: string) =>
      void this.changeTenants(
        "DELETE",
        `/admin/tenants/${encodeURIComponent(tenantId)}/members/${encodeURIComponent(userId)}`,
      ),
  };

  private renderSummary({ users, databases }: Usage) {
    const usersByApp = new Map<string, Set<string>>();
    for (const database of databases) {
      usersByApp.set(
        database.dbName,
        (usersByApp.get(database.dbName) ?? new Set()).add(database.tenantId),
      );
    }
    const stats = [
      ["users", users.length],
      ...[...usersByApp]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([dbName, userIds]) => [dbName, userIds.size] as const),
    ] as const;
    return html`
      <dl class="readout">
        ${stats.map(
          ([label, value]) => html`
            <div>
              <dt>${label}</dt>
              <dd>${value}</dd>
            </div>
          `,
        )}
      </dl>
    `;
  }

  private renderUsers({ users, databases, tenants }: Usage) {
    const knownTenants = new Set(tenants.map((tenant) => tenant.id));
    const unknown = [...new Set(databases.map((database) => database.tenantId))].filter(
      (tenantId) => !knownTenants.has(tenantId),
    );
    const databasesOf = (tenantId: string) =>
      databases.filter((database) => database.tenantId === tenantId);
    const userDatabases = (userId: string) =>
      databases.filter((database) =>
        tenants.some(
          (tenant) =>
            tenant.id === database.tenantId &&
            tenant.members.some((member) => member.userId === userId),
        ),
      );
    return html`
      <section class="section">
        <h2>Users</h2>
        <p class="muted">
          × counts historical sync replica records for that tenant/database scope,
          not online devices or only this user's clients.
        </p>
        <ul class="rows">
          ${users.map(
            (user) => html`
              <li class="user">
                <span class="user-email">${user.email}</span>
                <span class="user-joined muted"
                  >${joined.format(new Date(user.createdAt))}</span
                >
                <span class="user-apps">${apps(userDatabases(user.id), tenants)}</span>
              </li>
            `,
          )}
          ${unknown.map(
            (tenantId) => html`
              <li class="user">
                <span class="user-email muted" title=${tenantId}
                  >Unknown tenant · ${tenantId}</span
                >
                <span></span>
                <span class="user-apps">${apps(databasesOf(tenantId), tenants)}</span>
              </li>
            `,
          )}
        </ul>
      </section>
    `;
  }

  private renderContent(): TemplateResult {
    switch (this.state.kind) {
      case "loading":
        return html`<p class="muted">Loading…</p>`;
      case "signed-out":
        return html`
          <m-empty-state title="$ admin --login" message="Sign in with the admin account.">
            <button
              slot="action"
              type="button"
              class="button"
              @click=${() => void authClient.authorize()}
            >
              Sign in
            </button>
          </m-empty-state>
        `;
      case "forbidden":
        return html`
          <m-empty-state
            title="$ admin: permission denied"
            message="This account is not the admin account. Sign out and sign in as the admin."
          >
          </m-empty-state>
        `;
      case "error":
        return html`<p class="error">${this.state.message}</p>`;
      case "ready":
        return html`
          ${this.renderSummary(this.state.usage)}
          <div class="columns">
            ${this.renderUsers(this.state.usage)}
            ${tenantList(
              this.state.usage.tenants,
              this.state.usage.users,
              this.state.usage.roles,
              this.tenantHandlers,
            )}
          </div>
        `;
    }
  }

  private render() {
    const canRefresh = this.state.kind === "ready" || this.state.kind === "error";
    render(
      page({
        title: "Overview",
        ...(canRefresh && {
          actions: html`<button
            type="button"
            class="icon-button refresh-button"
            aria-label="Refresh"
            title="Refresh"
            @click=${this.load}
          >
            ${refreshIcon}
          </button>`,
        }),
        content: this.renderContent(),
      }),
      this,
    );
  }
}
