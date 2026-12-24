import { createClient } from "@openauthjs/openauth/client";
import type { Database } from "bun:sqlite";
import { Config } from "./config";
import { subjects } from "./subjects";

/** Persist a user and provision a personal tenant when the user is first created. */
export function getOrCreateUser(db: Database, email: string): string {
  const userID = hashEmail(email);
  const now = Date.now();

  return db.transaction(() => {
    const createdUser = db
      .query<{ id: string }, [string, string, number]>(
        `INSERT INTO users (id, email, created_at)
         VALUES (?, ?, ?)
         ON CONFLICT(email) DO NOTHING
         RETURNING id`,
      )
      .get(userID, email, now);

    if (createdUser) {
      const tenantID = crypto.randomUUID();
      db.query("INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)").run(
        tenantID,
        "Personal",
        now,
      );
      db.query(
        `INSERT INTO memberships (tenant_id, user_id, role, created_at)
         VALUES (?, ?, 'owner', ?)`,
      ).run(tenantID, createdUser.id, now);
      return createdUser.id;
    }

    const user = db
      .query<{ id: string }, [string]>("SELECT id FROM users WHERE email = ?")
      .get(email);
    if (!user) {
      throw new Error("Unable to create or retrieve user");
    }
    return user.id;
  })();
}

/**
 * Legacy user-keyed sync partition, derived from OpenAuth's token subject.
 * Only for identifying existing data during migration, never a new tenant ID.
 */
export async function tenantIDFor(userID: string): Promise<string> {
  const data = new TextEncoder().encode(JSON.stringify({ userID }));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-1", data));
  const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `user:${hex.slice(0, 16)}`;
}

export function getEmailForUser(db: Database, userID: string): string | null {
  const user = db
    .query<{ email: string }, [string]>("SELECT email FROM users WHERE id = ?")
    .get(userID);
  return user?.email ?? null;
}

export const routes = (
  db: Database,
  config: Config,
  corsHeadersForOrigin: (origin: string | null) => Headers,
) => {
  // Create once, not on every request.
  const auth = createClient({
    clientID: "auth",
    issuer: config.issuer,
  });

  return {
    "/me": {
      OPTIONS: (request: Bun.BunRequest<"/me">) =>
        handleMeOptions(request, corsHeadersForOrigin),
      GET: (request: Bun.BunRequest<"/me">) =>
        handleMe(request, db, auth, corsHeadersForOrigin),
    },
    ...adminRoutes(db, auth, config, corsHeadersForOrigin),
    "/me/roles": {
      OPTIONS: (request: Request) => handleMeOptions(request, corsHeadersForOrigin),
      GET: (request: Bun.BunRequest<"/me/roles">) =>
        handleMeRoles(request, db, auth, corsHeadersForOrigin),
    },
  };
};

/** Admin-only routes: users, tenants, and tenant members. */
function adminRoutes(
  db: Database,
  auth: ReturnType<typeof createClient>,
  config: Config,
  corsHeadersForOrigin: (origin: string | null) => Headers,
) {
  /** Runs `handler` only for the admin tenant, adding CORS headers to every answer. */
  const admin =
    <Path extends string>(
      handler: (request: Bun.BunRequest<Path>) => Response | Promise<Response>,
    ) =>
    async (request: Bun.BunRequest<Path>): Promise<Response> => {
      const status = await adminStatus(request, db, auth, config);
      const response =
        status === 200
          ? await handler(request)
          : Response.json(
              { error: status === 401 ? "Unauthorized" : "Forbidden" },
              { status },
            );
      corsHeadersForOrigin(request.headers.get("origin")).forEach((value, key) =>
        response.headers.set(key, value),
      );
      response.headers.set("Cache-Control", "no-store");
      return response;
    };
  const options = (request: Request) => handleMeOptions(request, corsHeadersForOrigin);

  return {
    "/admin/users": {
      OPTIONS: options,
      GET: admin<"/admin/users">(async () => Response.json({ users: await listUsers(db) })),
    },
    "/admin/tenants": {
      OPTIONS: options,
      GET: admin<"/admin/tenants">(() =>
        Response.json({ tenants: listTenants(db), roles: listRoles(db) }),
      ),
      POST: admin<"/admin/tenants">(async (request) => {
        const { name } = await readJSON(request);
        if (typeof name !== "string" || !name.trim() || name.length > 100) {
          return Response.json({ error: "Name must be 1 to 100 characters" }, { status: 400 });
        }
        return Response.json(createTenant(db, name.trim()), { status: 201 });
      }),
    },
    "/admin/tenants/:tenantID/members": {
      OPTIONS: options,
      POST: admin<"/admin/tenants/:tenantID/members">(async (request) => {
        const { userId, role } = await readJSON(request);
        if (typeof userId !== "string" || typeof role !== "string") {
          return Response.json({ error: "Expected userId and role" }, { status: 400 });
        }
        return setMembership(db, request.params.tenantID, userId, role)
          ? new Response(null, { status: 204 })
          : Response.json({ error: "Tenant, user, or role not found" }, { status: 404 });
      }),
    },
    "/admin/tenants/:tenantID/members/:userID": {
      OPTIONS: options,
      DELETE: admin<"/admin/tenants/:tenantID/members/:userID">((request) => {
        removeMembership(db, request.params.tenantID, request.params.userID);
        return new Response(null, { status: 204 });
      }),
    },
  };
}

function handleMeOptions(
  request: Request,
  corsHeadersForOrigin: (origin: string | null) => Headers,
): Response {
  const headers = corsHeadersForOrigin(request.headers.get("origin"));
  if (!headers.has("Access-Control-Allow-Origin")) {
    return new Response(null, { status: 403, headers });
  }
  return new Response(null, { status: 204, headers });
}

async function handleMe(
  request: Request,
  db: Database,
  auth: ReturnType<typeof createClient>,
  corsHeadersForOrigin: (origin: string | null) => Headers,
): Promise<Response> {
  const origin = request.headers.get("origin");
  const headers = corsHeadersForOrigin(origin);
  if (origin && !headers.has("Access-Control-Allow-Origin")) {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  const token = request.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) {
    return Response.json({ error: "Unauthorized" }, { status: 401, headers });
  }

  const verified = await auth.verify(subjects, token);
  if (verified.err) {
    return Response.json({ error: "Unauthorized" }, { status: 401, headers });
  }

  const email = getEmailForUser(db, verified.subject.properties.userID);
  if (!email) {
    return Response.json({ error: "User not found" }, { status: 404, headers });
  }

  headers.set("Cache-Control", "no-store");
  return Response.json({ email }, { status: 200, headers });
}

/** 200 when the token's user is a member of the admin tenant, else 401 or 403. */
async function adminStatus(
  request: Request,
  db: Database,
  auth: ReturnType<typeof createClient>,
  config: Config,
): Promise<200 | 401 | 403> {
  const token = request.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  const verified = token ? await auth.verify(subjects, token) : undefined;
  if (!verified || verified.err) {
    return 401;
  }
  if (config.adminTenantID === undefined) {
    return 403;
  }
  const membership = db
    .query("SELECT 1 FROM memberships WHERE tenant_id = ? AND user_id = ?")
    .get(config.adminTenantID, verified.subject.properties.userID);
  return membership ? 200 : 403;
}

/** Identity and membership are separate: users do not own an implicit sync partition. */
function listUsers(db: Database) {
  const rows = db
    .query<{ id: string; email: string; created_at: number }, []>(
      "SELECT id, email, created_at FROM users ORDER BY created_at",
    )
    .all();
  return rows.map(({ id, email, created_at }) => ({
    id,
    email,
    createdAt: new Date(created_at).toISOString(),
  }));
}

async function readJSON(request: Request): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => null);
  return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
}

/** The roles a membership may have, from the `roles` table. */
export function listRoles(db: Database): string[] {
  return db
    .query<{ name: string }, []>("SELECT name FROM roles ORDER BY name")
    .all()
    .map(({ name }) => name);
}

/** Every tenant, oldest first, with its members. */
export function listTenants(db: Database) {
  const tenants = db
    .query<{ id: string; name: string; created_at: number }, []>(
      "SELECT id, name, created_at FROM tenants ORDER BY created_at, id",
    )
    .all();
  const members = db
    .query<{ tenant_id: string; user_id: string; email: string; role: string }, []>(
      `SELECT memberships.tenant_id, memberships.user_id, users.email, memberships.role
       FROM memberships JOIN users ON users.id = memberships.user_id
       ORDER BY memberships.created_at, users.email`,
    )
    .all();
  return tenants.map(({ id, name, created_at }) => ({
    id,
    name,
    createdAt: new Date(created_at).toISOString(),
    members: members
      .filter((member) => member.tenant_id === id)
      .map(({ user_id, email, role }) => ({ userId: user_id, email, role })),
  }));
}

export function createTenant(db: Database, name: string) {
  const tenant = { id: crypto.randomUUID(), name, createdAt: new Date().toISOString() };
  db.query("INSERT INTO tenants (id, name, created_at) VALUES (?, ?, ?)").run(
    tenant.id,
    name,
    Date.parse(tenant.createdAt),
  );
  return { ...tenant, members: [] };
}

/**
 * Adds the user to the tenant, or changes their role.
 * False when the tenant, the user, or the role does not exist.
 */
export function setMembership(db: Database, tenantID: string, userID: string, role: string) {
  const exists = db
    .query<{ found: number }, [string, string, string]>(
      `SELECT (SELECT 1 FROM tenants WHERE id = ?) AND (SELECT 1 FROM users WHERE id = ?)
        AND (SELECT 1 FROM roles WHERE name = ?) AS found`,
    )
    .get(tenantID, userID, role);
  if (!exists?.found) {
    return false;
  }
  db.query(
    `INSERT INTO memberships (tenant_id, user_id, role, created_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (tenant_id, user_id) DO UPDATE SET role = excluded.role`,
  ).run(tenantID, userID, role, Date.now());
  return true;
}

export function removeMembership(db: Database, tenantID: string, userID: string) {
  db.query("DELETE FROM memberships WHERE tenant_id = ? AND user_id = ?").run(
    tenantID,
    userID,
  );
}

async function handleMeRoles(
  request: Request,
  db: Database,
  auth: ReturnType<typeof createClient>,
  corsHeadersForOrigin: (origin: string | null) => Headers,
): Promise<Response> {
  const origin = request.headers.get("origin");
  const headers = corsHeadersForOrigin(origin);
  headers.set("Cache-Control", "no-store");
  if (origin && !headers.has("Access-Control-Allow-Origin")) {
    return Response.json({ error: "Forbidden" }, { status: 403, headers });
  }
  const token = request.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];

  if (!token) {
    return Response.json({ error: "Unauthorized" }, { status: 401, headers });
  }

  const verified = await auth.verify(subjects, token);
  if (verified.err) {
    return Response.json({ error: "Unauthorized" }, { status: 401, headers });
  }

  const userID = verified.subject.properties.userID;
  const roles = db
    .query<{ tenant_id: string; name: string; role: string }, [string]>(
      `
            SELECT tenants.id as tenant_id, tenants.name, memberships.role
            FROM users 
            JOIN memberships on memberships.user_id = users.id
            JOIN tenants on tenants.id = memberships.tenant_id
            WHERE users.id = ?`,
    )
    .all(userID);

  return Response.json(roles, { status: 200, headers });
}

/** Keep the existing token subject ID format until the planned UUID migration. */
function hashEmail(email: string): string {
  const data = new TextEncoder().encode(email);
  // Retain the same SHA-256 derivation used before persistence.
  const digest = new Bun.CryptoHasher("sha256").update(data).digest("hex");
  return `user_${digest.slice(0, 16)}`;
}
