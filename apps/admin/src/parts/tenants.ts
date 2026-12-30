import { html, nothing, type TemplateResult } from "lit-html";
import { picker } from "./picker";

export type Tenant = {
  id: string;
  name: string;
  members: { userId: string; email: string; role: string }[];
};

type Handlers = {
  onCreate: (name: string) => void;
  onAssign: (tenantId: string, userId: string, role: string) => void;
  onRemove: (tenantId: string, userId: string) => void;
};

/**
 * Tenants with their members, a field to create one, and controls to assign users.
 * `roles` are the roles auth allows, so the controls offer only those.
 */
export function tenantList(
  list: Tenant[],
  users: { id: string; email: string }[],
  roles: string[],
  { onCreate, onAssign, onRemove }: Handlers,
): TemplateResult {
  const create = (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const name = String(new FormData(form).get("name") ?? "").trim();
    if (name) {
      onCreate(name);
      form.reset();
    }
  };
  // New members start with the least access; change the role afterwards in their row.
  const defaultRole = roles.includes("member") ? "member" : (roles[0] ?? "");
  return html`
    <section class="section">
      <h2>Tenants</h2>
      <ul class="rows">
        ${list.map((tenant) => tenantGroup(tenant, users, roles, {
          onAssign,
          onRemove,
          defaultRole,
        }))}
      </ul>
      <form class="tenant-create" @submit=${create}>
        <m-input type="text" name="name" placeholder="New tenant name" aria-label="New tenant name"
          required maxlength="100" autocomplete="off"></m-input>
        <button class="button">Create</button>
      </form>
    </section>
  `;
}

function tenantGroup(
  tenant: Tenant,
  users: { id: string; email: string }[],
  roles: string[],
  { onAssign, onRemove, defaultRole }: Omit<Handlers, "onCreate"> & { defaultRole: string },
): TemplateResult {
  const memberIds = new Set(tenant.members.map((member) => member.userId));
  const candidates = users.filter((user) => !memberIds.has(user.id));
  const count = tenant.members.length;
  return html`
    <li class="tenant">
      <div class="tenant-header">
        <h3>${tenant.name}</h3>
        <span class="muted">${count} ${count === 1 ? "member" : "members"}</span>
      </div>
      <ul class="members">
        ${tenant.members.map((member) => html`
          <li>
            <span class="member-email">${member.email}</span>
            ${picker({
              id: `role-${tenant.id}-${member.userId}`,
              label: `Role of ${member.email}`,
              trigger: member.role,
              options: roles.map((role) => ({ value: role, label: role,
                selected: role === member.role })),
              onPick: (role) => onAssign(tenant.id, member.userId, role),
            })}
            <button type="button" class="icon-button remove-button"
              aria-label=${`Remove ${member.email} from ${tenant.name}`}
              title="Remove" @click=${() => onRemove(tenant.id, member.userId)}>×</button>
          </li>
        `)}
      </ul>
      ${candidates.length > 0
        ? html`<div class="add-member">${picker({
            id: `add-${tenant.id}`,
            label: `Add member to ${tenant.name}`,
            trigger: "+ Add member",
            options: candidates.map((user) => ({ value: user.id, label: user.email })),
            onPick: (userId) => onAssign(tenant.id, userId, defaultRole),
          })}</div>`
        : nothing}
    </li>
  `;
}
