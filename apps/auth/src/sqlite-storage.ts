import { Database } from "bun:sqlite"
import { joinKey, splitKey, type StorageAdapter } from "@openauthjs/openauth/storage/storage"

/**
 * SQLite-backed StorageAdapter for OpenAuth.
 *
 * Schema: one `kv` table keyed by the 0x1F-joined key (matching MemoryStorage),
 * with an optional `expiry` in unix milliseconds. `get` and `scan` filter
 * expired rows lazily; the `sweep` subcommand does the actual DELETE.
 */
export function openDatabase(dbPath: string): Database {
  const db = new Database(dbPath, { create: true })
  db.exec("PRAGMA journal_mode = WAL")
  db.exec("PRAGMA synchronous = NORMAL")
  db.exec("PRAGMA foreign_keys = ON")
  db.exec(`
    CREATE TABLE IF NOT EXISTS kv (
      key    TEXT PRIMARY KEY,
      value  TEXT NOT NULL,
      expiry INTEGER
    )
  `)
  db.exec(`CREATE INDEX IF NOT EXISTS kv_expiry ON kv(expiry) WHERE expiry IS NOT NULL`)
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id         TEXT PRIMARY KEY,
      email      TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tenants (
      id         TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS memberships (
      tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role       TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (tenant_id, user_id)
    );

    CREATE INDEX IF NOT EXISTS memberships_by_user ON memberships(user_id);
  `)
  migrateDatabase(db)
  return db
}

/**
 * Schema changes that CREATE TABLE IF NOT EXISTS cannot make, in order. A database's
 * `user_version` counts how many have run. Append new ones; never edit or reorder them.
 */
const migrations: ((db: Database) => void)[] = [
  function dropTenantOwnerColumn(db) {
    const columns = db
      .query<{ name: string }, []>("PRAGMA table_info(tenants)")
      .all()
      .map(({ name }) => name)
    if (!columns.includes("personal_owner_user_id")) {
      return
    }
    db.exec(`
      CREATE TABLE tenants_migration (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      INSERT INTO tenants_migration (id, name, created_at)
        SELECT id, name, created_at FROM tenants;
      DROP TABLE tenants;
      ALTER TABLE tenants_migration RENAME TO tenants;
    `)
  },

  // The roles a membership may have. A membership with any other role is rejected.
  function addRoles(db) {
    db.exec(`
      CREATE TABLE roles (
        name TEXT PRIMARY KEY
      );
      INSERT INTO roles (name) VALUES ('owner'), ('member');

      CREATE TABLE memberships_migration (
        tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role       TEXT NOT NULL REFERENCES roles(name),
        created_at INTEGER NOT NULL,
        PRIMARY KEY (tenant_id, user_id)
      );
      INSERT INTO memberships_migration (tenant_id, user_id, role, created_at)
        SELECT tenant_id, user_id, role, created_at FROM memberships;
      DROP TABLE memberships;
      ALTER TABLE memberships_migration RENAME TO memberships;
      CREATE INDEX memberships_by_user ON memberships(user_id);
    `)
  },
]

/** Run the migrations this database has not had yet, each in its own transaction. */
export function migrateDatabase(db: Database): void {
  const { user_version: version } = db
    .query<{ user_version: number }, []>("PRAGMA user_version")
    .get()!
  // Rebuilding a table drops it, which must not cascade into the rows that point at it.
  db.exec("PRAGMA foreign_keys = OFF")
  try {
    migrations.slice(version).forEach((migrate, index) => {
      db.transaction(() => {
        migrate(db)
        const errors = db.query("PRAGMA foreign_key_check").all()
        if (errors.length > 0) {
          const count = errors.length
          throw new Error(`Auth migration ${migrate.name} left ${count} foreign key error(s)`)
        }
        db.exec(`PRAGMA user_version = ${version + index + 1}`)
      })()
    })
  } finally {
    db.exec("PRAGMA foreign_keys = ON")
  }
}

export function SqliteStorage(db: Database): StorageAdapter {
  const getStmt = db.query<{ value: string; expiry: number | null }, [string]>(
    "SELECT value, expiry FROM kv WHERE key = ?",
  )
  const upsertStmt = db.query<never, [string, string, number | null]>(
    `INSERT INTO kv (key, value, expiry) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, expiry = excluded.expiry`,
  )
  const removeStmt = db.query<never, [string]>("DELETE FROM kv WHERE key = ?")
  const removeExpiredOne = db.query<never, [string]>("DELETE FROM kv WHERE key = ?")
  return {
    async get(key: string[]) {
      const k = joinKey(key)
      const row = getStmt.get(k)
      if (!row) {
        return undefined
      }
      if (row.expiry !== null && Date.now() >= row.expiry) {
        removeExpiredOne.run(k)
        return undefined
      }
      return JSON.parse(row.value)
    },

    async set(key: string[], value: unknown, expiry?: Date) {
      upsertStmt.run(joinKey(key), JSON.stringify(value), expiry ? expiry.getTime() : null)
    },

    async remove(key: string[]) {
      removeStmt.run(joinKey(key))
    },

    async *scan(prefix: string[]) {
      const start = joinKey(prefix)
      const end = prefixUpperBound(start)
      const now = Date.now()
      const rows = db
        .query<
          { key: string; value: string; expiry: number | null },
          [string, string]
        >("SELECT key, value, expiry FROM kv WHERE key >= ? AND key < ? ORDER BY key")
        .all(start, end)
      for (const row of rows) {
        if (row.expiry !== null && now >= row.expiry) {
          continue
        }
        yield [splitKey(row.key), JSON.parse(row.value)] as [string[], unknown]
      }
    },
  }
}

/** Sweep expired rows. Returns rows deleted. */
export function sweepExpired(db: Database): number {
  const result = db.query("DELETE FROM kv WHERE expiry IS NOT NULL AND expiry <= ?").run(Date.now())
  return Number(result.changes)
}

/**
 * Smallest string strictly greater than every string with `prefix` as prefix,
 * so that `key >= prefix AND key < upper` matches exactly the prefix range.
 * Increments the last byte; if the prefix is empty or ends at 0xFFFF, falls
 * back to appending a high sentinel.
 */
function prefixUpperBound(prefix: string): string {
  if (prefix.length === 0) {
    return "\uFFFF"
  }
  const last = prefix.charCodeAt(prefix.length - 1)
  if (last === 0xffff) {
    return prefix + "\uFFFF"
  }
  return prefix.slice(0, -1) + String.fromCharCode(last + 1)
}
