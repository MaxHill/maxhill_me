/** Prepare a NEW migrated SQLite copy. Never updates the source database. */
import { Database } from "bun:sqlite";
import { existsSync, linkSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export type TenantMapping = {
  sourceTenantId: string;
  destinationTenantId: string;
  userId: string;
};

export function prepareTenantMigration(
  sourcePath: string,
  authPath: string,
  outputPath: string,
  mappings: TenantMapping[],
): void {
  if (
    !mappings.length ||
    existsSync(outputPath) ||
    resolve(sourcePath) === resolve(outputPath)
  ) {
    throw new Error("Provide explicit mappings and a new output path");
  }
  const source = new Database(sourcePath, { readonly: true });
  const auth = new Database(authPath, { readonly: true });
  const temporary = mkdtempSync(join(dirname(resolve(outputPath)), ".tenant-migration-"));
  let destination: Database | undefined;
  try {
    // SQLite copies a consistent view including any WAL, unlike copying the file.
    source.query("VACUUM INTO ?").run(join(temporary, "sync.sqlite"));
    destination = new Database(join(temporary, "sync.sqlite"));
    const db = destination;
    const seen = new Set<string>();
    db.transaction(() => {
      for (const mapping of mappings) {
        const { sourceTenantId, destinationTenantId, userId } = mapping;
        if (!sourceTenantId || !destinationTenantId || !userId || seen.has(sourceTenantId)) {
          throw new Error(
            "Mappings must have distinct, explicit sources, destinations and users",
          );
        }
        seen.add(sourceTenantId);
        if (
          !auth
            .query("SELECT 1 FROM memberships WHERE tenant_id = ? AND user_id = ?")
            .get(destinationTenantId, userId)
        )
          throw new Error("Destination membership is missing");
        if (
          !db
            .query("SELECT 1 FROM client_sync_state WHERE tenant_id = ? LIMIT 1")
            .get(sourceTenantId)
        ) {
          throw new Error(`Unknown source partition ${sourceTenantId}`);
        }
        for (const table of ["crdt_operations", "client_sync_state"]) {
          if (
            db
              .query(`SELECT 1 FROM ${table} WHERE tenant_id = ? LIMIT 1`)
              .get(destinationTenantId)
          ) {
            throw new Error(`Destination partition is not empty: ${destinationTenantId}`);
          }
          db.query(`UPDATE ${table} SET tenant_id = ? WHERE tenant_id = ?`).run(
            destinationTenantId,
            sourceTenantId,
          );
        }
      }
      if (db.query("PRAGMA integrity_check").get()?.integrity_check !== "ok") {
        throw new Error("Migrated copy failed integrity_check");
      }
    })();
    destination.close();
    destination = undefined;
    linkSync(join(temporary, "sync.sqlite"), outputPath); // Exclusive publication; no overwrite.
  } finally {
    destination?.close();
    source.close();
    auth.close();
    rmSync(temporary, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [source, auth, output, mappingFile] = process.argv.slice(2);
  if (!source || !auth || !output || !mappingFile) {
    throw new Error("Usage: bun migrate-tenants.ts SOURCE AUTH NEW_OUTPUT MAPPINGS.json");
  }
  prepareTenantMigration(source, auth, output, await Bun.file(mappingFile).json());
  console.log(
    "Prepared a migrated copy. Source unchanged. No deployment or cutover performed.",
  );
}
