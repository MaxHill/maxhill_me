import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareTenantMigration } from "./migrate-tenants";

test("prepares an exclusive copy preserving operation and client frontiers, not the input", () => {
  const dir = mkdtempSync(join(tmpdir(), "tenant-migration-"));
  try {
    const sourcePath = join(dir, "source"),
      authPath = join(dir, "auth"),
      output = join(dir, "output");
    const db = new Database(sourcePath);
    db.exec(`CREATE TABLE crdt_operations (tenant_id TEXT, db_name TEXT, server_version INTEGER, version INTEGER);
      CREATE TABLE client_sync_state (tenant_id TEXT, db_name TEXT, client_id TEXT, last_mutation_id INTEGER, last_client_version INTEGER);
      INSERT INTO crdt_operations VALUES ('old','golf',71,13);
      INSERT INTO client_sync_state VALUES ('old','golf','replica',9,13);`);
    db.close();
    const auth = new Database(authPath);
    auth.exec(
      "CREATE TABLE memberships (tenant_id TEXT,user_id TEXT); INSERT INTO memberships VALUES ('team','person');",
    );
    auth.close();
    const mappings = [
      { sourceTenantId: "old", destinationTenantId: "team", userId: "person" },
    ];
    prepareTenantMigration(sourcePath, authPath, output, mappings);
    const result = new Database(output),
      original = new Database(sourcePath);
    expect(result.query("SELECT * FROM crdt_operations").get()).toEqual({
      tenant_id: "team",
      db_name: "golf",
      server_version: 71,
      version: 13,
    });
    expect(result.query("SELECT * FROM client_sync_state").get()).toEqual({
      tenant_id: "team",
      db_name: "golf",
      client_id: "replica",
      last_mutation_id: 9,
      last_client_version: 13,
    });
    expect(original.query("SELECT tenant_id FROM crdt_operations").get()).toEqual({
      tenant_id: "old",
    });
    expect(() => prepareTenantMigration(sourcePath, authPath, output, mappings)).toThrow();
    result.close();
    original.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
