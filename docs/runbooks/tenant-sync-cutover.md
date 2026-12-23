# Tenant-scoped sync cutover

This procedure prepares copies and requires a separately authorized deployment.
It does not run as part of application startup. Never use Add local work to
migrate an already-authenticated replica's pending operation stream.

## Prepare explicit mappings and preserve the originals

Stop old clients and pause writes during the actual cutover. Back up the auth
and sync SQLite databases with SQLite-aware backup tooling, including WAL state.
For each of the two existing users, inspect the actual legacy partition key,
choose its destination tenant UUID, and verify that user's membership. A signup
tenant is ordinary; no personal-tenant pointer is introduced.

Create a reviewed JSON file containing explicit entries:

```json
[
  {
    "sourceTenantId": "user:legacy-subject",
    "destinationTenantId": "the-chosen-tenant-uuid",
    "userId": "the-existing-user-id"
  }
]
```

Run the preparer against local backup copies:

```sh
bun apps/syncdb-server/scripts/migrate-tenants.ts \
  backup-sync.sqlite backup-auth.sqlite prepared-sync.sqlite mappings.json
```

The script opens inputs read-only, uses `VACUUM INTO` for a consistent copied
database, verifies destination membership, refuses nonempty destinations, and
rekeys both `crdt_operations` and `client_sync_state` in one transaction.
Operation dots, server versions, watermarks and checkpoints remain unchanged.
It publishes only a new output file and refuses to overwrite an existing one.
Compare row counts and frontiers and retain every original. It never deploys
the output, restarts production, or writes to the input database.

## Prepare owned browser replicas before opening new scoped caches

Close other app tabs and stop old clients first. In the corresponding app's
browser context, the exported app helper `prepareLegacyReplica` accepts explicit
`sourceName`, `userId`, `tenantId`, and `dbName`. Source names are `golf-v3` and
`streaks`; destinations are `userId:tenantId:dbName`.

The helper verifies the existing owner marker and refuses an existing
destination. It captures rows, operation log and client state consistently,
then prepares the new database while retaining the source. It preserves the
client ID, pending mutation sequence, logical clock, and pull cursor so the
new tenant scope resumes against the server's rekeyed mutation state. Source
and destination transactions never remain open together. Run only with an
explicitly reviewed mapping and stable source; never classify a previous
account's replica as guest data because a token is absent.

If the new app has already created a destination cache, stop and inspect it;
the helper deliberately does not merge or replace it. A failed preparation may
leave an empty target schema, which also requires inspection rather than an
automatic delete. Preserve pending work in both copies. Preparation is not
confirmation that those changes uploaded.

## Coordinate the protocol boundary

Deployments/cutover require approval. Update server and app artifacts together.
HTTP `/v4/sync` requires `wireVersion: 4`, explicit `tenantId`, and `scopeHash`;
the embedded CRDT packet remains protocol 3. Old `/sync`, `/v2/sync`, and
`/v3/sync` requests return `SYNC_ENDPOINT_RETIRED`, and unscoped subscriptions
are refused. Service-worker reload behavior does not replace closing stale
tabs. There is no legacy endpoint redirect into a new writable partition.

After the authorized cutover, verify distinct-user collaboration in one tenant,
isolation across tenants and browser accounts, an acknowledged upload of each
migrated replica's pending prefix, and membership denial/outage behavior.
Retain backups and legacy browser sources until verified. No production
migration has been executed by implementing this procedure.
