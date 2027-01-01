# `@maxhill/syncdb`

Offline-first CRDT data for the browser. Data lives in IndexedDB on the
device. The app can sync with `syncdb-server` when a network is available.

This guide starts with a small local database. Later sections add indexes,
queries, change handlers, and server sync.

## Install

```bash
pnpm add @maxhill/syncdb
```

The package is a workspace library in this monorepo. Apps depend on it with
`workspace:*`.

## 1. Open a database

Pick a short `dbName`. Allowed characters: letters, digits, `_`, `-`.
Length: 1 to 64.

```ts
import { newDatabase } from "@maxhill/syncdb";

const db = await newDatabase("golf")
  .addTable("clubs", {})
  .build()
  .open();
```

What this does:

1. Creates or opens an IndexedDB database named `golf`.
2. Registers a table named `clubs` (no indexes yet).
3. Mints a `clientId` on first open and stores it locally.

Close the database when the app tears down that session:

```ts
await db.close();
```

Closing a handle is terminal, including when the browser closes its storage.
Build a new handle to reopen the same persisted database. Closing never deletes
its data or changes its stored client id. Retained table handles reject new
transactions after close.

## 2. Write and read rows

Get a typed table handle. Use that handle for all row work.

```ts
const clubs = db.table("clubs");

await clubs.set("driver", {
  name: "Driver",
  loft: 10.5,
});

const row = await clubs.get("driver");
// { _key: "driver", name: "Driver", loft: 10.5 }
```

`set` merges into the row. Pass only the fields you change, and the
others stay:

```ts
await clubs.set("driver", { loft: 9.5 });
// { _key: "driver", name: "Driver", loft: 9.5 }
```

Only the fields you pass are stored and synced, so a write cannot overwrite
another device's edit to a field it did not touch.

Remove a row:

```ts
await clubs.delete("driver");
```

Notes:

- Row keys are your IDs (`string`, number, and other IndexedDB keys).
- Each row includes `_key` when you read it. Do not set `_key` yourself in a
  way that disagrees with the row key argument.
- Tables are flexible. You do not declare a column schema. Rows are untyped
  until you add a decoder (see section 6).

## 3. Add more tables

Chain `addTable` on the builder. Empty `{}` means no indexes on that table.

```ts
const db = await newDatabase("golf")
  .addTable("clubs", {})
  .addTable("shot_types", {})
  .addTable("shot_log", {})
  .build()
  .open();

const shotTypes = db.table("shot_types");
await shotTypes.set("putt", { name: "Putt" });
```

You must call `addTable` for every table you use with `db.table(...)`.
An unknown table name throws.

## 4. Scan a table

`query()` returns an async iterator over materialised rows.

```ts
for await (const club of clubs.query()) {
  console.log(club.name);
}
```

Filter by primary key range:

```ts
import { above, below, exact, between, asc, desc } from "@maxhill/syncdb";

// One key
for await (const club of clubs.query(exact("driver"))) {
  console.log(club);
}

// Keys after "c" (inclusive by default)
for await (const club of clubs.query(above("c"))) {
  console.log(club._key);
}

// Newest-style order when keys sort that way
for await (const club of clubs.query(desc)) {
  console.log(club._key);
}

// Range + direction
for await (const club of clubs.query(between("a", "m"), desc)) {
  console.log(club._key);
}
```

Default direction is ascending (`asc`).

## 5. Declare indexes and query them

Indexes are fixed at open time. Pass field lists in `addTable`.

```ts
const db = await newDatabase("golf")
  .addTable("clubs", {
    byName: ["name"],
    byLoft: ["loft"],
  })
  .addTable("golf_rounds", {
    byStartedAt: ["startedAt"],
  })
  .addTable("golf_round_holes", {
    byRoundId: ["roundId"],
    byRoundAndHole: ["roundId", "holeNumber"],
  })
  .build()
  .open();

const clubs = db.table("clubs");
await clubs.set("c1", { name: "Driver", loft: 10.5 });
await clubs.set("c2", { name: "Putter", loft: 3 });
```

Query through an index:

```ts
import { above, exact, desc } from "@maxhill/syncdb";

// All clubs ordered by loft index
for await (const club of clubs.index("byLoft").query()) {
  console.log(club.name, club.loft);
}

// Loft greater than 5
for await (const club of clubs.index("byLoft").query(above(5))) {
  console.log(club.name);
}

// Compound index: exact pair
const holes = db.table("golf_round_holes");
for await (const hole of holes.index("byRoundAndHole").query(exact(["round-1", 3]))) {
  console.log(hole);
}

// Time index, newest first
const rounds = db.table("golf_rounds");
for await (const round of rounds.index("byStartedAt").query(desc)) {
  console.log(round.startedAt);
}
```

Rules:

- Only use index names you passed to `addTable`.
- Unknown index names throw.
- The library keeps indexes up to date on local writes and on remote apply.

### Query helpers

```ts
import { exact, above, below, between } from "@maxhill/syncdb";

exact(value);

above(value); // inclusive by default
above(value, { inclusive: false });

below(value); // inclusive by default
below(value, { inclusive: false });

between(low, high);
between(low, high, {
  lowerInclusive: true,
  upperInclusive: true,
});
```

## 6. Type rows and relations

Rows come back as untyped objects until you give a table a decoder. A
decoder takes the stored row and returns your type, or `undefined` to hide
the row. Every read runs through it: `get`, `query`, and index queries.

```ts
import { newDatabase, type RawRow } from "@maxhill/syncdb";

type Habit = { _key: string; name: string; timesPerWeek: number };

function decodeHabit({ _key, name, timesPerWeek }: RawRow): Habit | undefined {
  if (typeof name !== "string" || typeof timesPerWeek !== "number") {
    return undefined;
  }
  return { _key, name, timesPerWeek };
}

const db = await newDatabase("streaks")
  .addTable("habits", {}, { decode: decodeHabit })
  .build()
  .open();

const habit = await db.table("habits").get("run"); // Habit | undefined
```

Writes follow the same type. `set` takes any of the row's fields, each
with a value of its type.

Check fields instead of casting. Rows merge field by field, so a row deleted
on one device and edited on another comes back holding only the edited
fields. A decoder that returns `undefined` for that row keeps it out of the
app. Hide a row only when it lacks a field the app cannot work without, and
fill in defaults for the rest, so older rows stay visible.

### Relations

`addRelation` declares that a field holds the key of a row in another
table. The child table needs an index on exactly that field.

```ts
const db = await newDatabase("streaks")
  .addTable("habits", {}, { decode: decodeHabit })
  .addTable("checkins", { byHabitId: ["habitId"] }, { decode: decodeCheckin })
  .addRelation({
    child: "checkins",
    field: "habitId",
    as: "habit", // checkin.habit
    parent: "habits",
    inverse: "checkins", // habit.checkins
  })
  .build()
  .open();
```

`include` embeds relations in the rows a read returns. A `many` relation
becomes a list, and a `one` relation becomes the row or `undefined`.

```ts
const habit = await db.table("habits").include("checkins").get("run");
habit?.checkins; // Checkin[]

for await (const checkin of db.table("checkins").include("habit").query()) {
  checkin.habit?.name; // string | undefined
}
```

Rules:

- Each included relation costs one more read per row. A `many` relation
  reads its index, and a `one` relation reads the parent by key.
- Relations are read only. Writing a row that holds a relation field throws,
  so a copy of the related rows never gets stored.
- Related rows come back in index order. Sort them yourself when the order
  matters.

To name the database type, let TypeScript infer it from the builder instead
of writing it out:

```ts
function schema() {
  return newDatabase("streaks").addTable(/* ... */);
}
type DB = ReturnType<ReturnType<typeof schema>["build"]>;
```

## 7. React to data changes

Subscribe when the UI must refresh after writes.

Every tab that opens the same local database gets every event, the tab that
made the change included. Events go through a `BroadcastChannel`, so a handler
runs in a later task, not during the write.

### One table

```ts
import type { TableChangeEvent } from "@maxhill/syncdb";

const stop = clubs.subscribe((event: TableChangeEvent) => {
  // event.table === "clubs"
  // event.source === "local" | "remote"
  void refreshClubList();
});

// Later
stop();
```

### Whole database

```ts
const stop = db.subscribe((event) => {
  console.log(event.table, event.source);
});
```

### Filter by source

```ts
// Writes from this browser / device only
db.subscribe(handler, "local");

// Rows applied after a successful sync() from other replicas
db.subscribe(handler, "remote");

// Default
db.subscribe(handler, "all");
```

| `source` | When it fires |
| --- | --- |
| `local` | `set` or `delete` on this replica, in any tab. |
| `remote` | `db.sync()` applied operations from other replicas |
| `all` | Both (default) |

Same table and source in one turn coalesce to one microtask notify.

Server SSE wake-ups are not this API. A wake-up only means: call `db.sync()`.
After `sync()` applies remote ops, these handlers run with `source: "remote"`.

## 8. Sync with the server

Point the builder at your versioned sync HTTP endpoint. Call `sync()` when you want to
push local ops and pull remote ops.

```ts
const db = await newDatabase("golf")
  .addTable("clubs", { byName: ["name"] })
  .withSyncRemote("https://sync.example.com/v4/sync", { tenantId: selectedTenantId })
  .withSyncHeaders(async () => {
    const token = await getAccessToken();
    if (!token) {
      return {};
    }
    return { Authorization: `Bearer ${token}` };
  })
  .withOnUnauthorized(async () => {
    // Return true to retry the request once (for example after refresh).
    const token = await refreshAccessToken();
    return token !== null;
  })
  .build()
  .open();

const acknowledgement = await db.sync(); // { clientId, lastMutationID }
```

Sync configuration requires an explicit tenant. The app selects it; SyncDB never
fetches memberships or defaults to a personal tenant. Local-only databases remain
usable without remote configuration, but calling `sync()` on one throws before
network access. HTTP transport v4 wraps the existing v3 CRDT packet with
`wireVersion: 4`, `tenantId`, and a `scopeHash` binding the tenant and packet hash.
The server rejects retired `/sync`, `/v2/sync`, and `/v3/sync` clients explicitly.
Identity JWTs are unchanged; authorization uses online tenant membership checks.

Storage and sync have independent lifetimes. Open storage with `DatabaseClient`,
then lease automatic sync only where the app needs it:

```ts
import { DatabaseClient, newDatabase } from "@maxhill/syncdb";

const scope = { userId: selectedUserId, tenantId: selectedTenantId };
const key = `${scope.userId}:${scope.tenantId}:golf`;
// Bind this handle's credentials to its account lifetime.
const build = (signal: AbortSignal) => newDatabase("golf")
  .addTable("clubs", { byName: ["name"] })
  .withLocalDatabaseName(key)
  .withSyncRemote("https://sync.example.com/v4/sync", {
    tenantId: scope.tenantId,
    upstreamChanges: true,
  })
  .withSyncHeaders(async () => {
    const token = await getAccessToken();
    signal.throwIfAborted();
    if (!token) { throw new Error("Sign in required"); }
    return { Authorization: `Bearer ${token}` };
  })
  .withOnUnauthorized(async () => (await refreshAccessToken()) !== null)
  .build();
const client = new DatabaseClient<ReturnType<typeof build>>();
const db = await client.open(key, build); // Storage only; no network work.
const stopSync = db.keepSynced();         // Route owns this background demand.
// Local storage is ready. Catch-up may still be running or offline.
stopSync();                              // Storage and explicit flushes stay usable.
```

Keep one client per account lifetime. Opening another key leaves previous handles
usable. Same-key opens share readiness; failed or browser-closed handles can be
opened again. `client.close()` ends all its handles, leases and observers without
deleting data. After an account change, close the old client and create a new one.
The key is an app identity, not a substitute for configuring the persisted
database name and tenant on the builder. Handles built directly with
`.build().open()` support the same `keepSynced()` and `flush()` operations.

The library shares one coordinator per persisted replica in a tab. Each
`keepSynced()` call returns an idempotent disposer. The last disposer stops
background demand, leaving storage and pending explicit uploads alive. The
coordinator owns a separate storage connection so closing one caller cannot
strand another caller's upload. The final handle closing cancels its coordinator.
Cancellation cannot undo a request the server already committed.

With Web Locks, one tab owns initial catch-up, local-change wake-ups, the 60-second
timer, online hints and optional upstream SSE. A separate lock covers the entire
request-read/network/response-commit exchange, including explicit flushes by
nonleader tabs. No leader RPC is needed. Without Web Locks, each tab can run
background effects; exchanges remain serialized within a tab, with existing
protocol validation across tabs, but cross-tab exclusivity is not guaranteed.
Setting `upstreamChanges` is optional. Apps must not add another scheduler.

`db.status` and `db.observeStatus(listener)` separate local storage availability
from sync health. Storage reports `opening`, `ready`, `failed`, or `closed`;
browser closure also reports a reason. `status.sync?.outcome === null` means no
sync outcome yet, not an empty remote database. `client.observeSync(key, listener)`
observes health for one opened identity. Ordinary network failures are
retryable; access denial and endpoint retirement stop automatic effects without
deleting local data. Open handles retain scoped health even when no route requests
sync. The client also retains terminal blocks across browser-driven handle
replacement. Apps may resume only the exact observed
access denial after verifying membership with `client.resumeSync(key, observed)`.
Membership verification cannot resume a retired endpoint.

`db.flush()` waits for a covering run and returns `success`, `retryableFailure`,
`blocked`, or `stopped`. A request made during an upload waits for a trailing run.
`db.flush(receipt)` additionally returns `pending` when the acknowledgement does
not cover that client's mutation watermark. `db.sync()` shares the same queue,
returning an acknowledgement or throwing on failure.

Import destinations use ordinary `client.open()` and `db.flush(receipt)`, with no
background lease, temporary client or visible workspace change. Import
eligibility, source retention, snapshots and retry policy remain app decisions.

Typical app pattern:

1. Write locally any time (offline is fine).
2. Open storage as needed; let the visible route lease background sync.
3. UI handlers with `source: "remote"` refresh lists after pull.

Auth headers are optional. Without them the server rejects protected routes.

### Consistent snapshots, atomic writes, and local metadata

`snapshot(tableNames)` returns decoded, materialized objects from one readonly
transaction. It omits deleted rows and CRDT metadata and does not load `include`
relations. Capture finishes before destination writes begin; the app selects
eligible tables and preserves stored relationship IDs.

```ts
const captured = await source.snapshot(["notes"]);
const through = await destination.write(async (tx) => {
  const previous = await tx.local.get<{ through: MutationReceipt | null }>(transferId);
  if (previous) return previous.through;
  let through: MutationReceipt | null = null;
  for (const note of captured.notes) {
    through = await tx.table("notes").set(note._key, note);
  }
  await tx.local.set(transferId, { through });
  return through;
});
const uploaded = through === null || (await destination.flush(through)).kind === "success";
// Keep source intact until upload confirmation. This example never deletes it.
```

Import `MutationReceipt` as a type from this package. The app persists a stable
transfer ID and the selected snapshot/destination for retries. `tx.local` is a
generic local-only key/value namespace inside `clientState`, not a replicated
table. Its reads/writes share the transaction with object changes, operation
log, clock and mutation IDs; keys cannot collide with engine state. Markers do
not appear in snapshots or uploads. There is no guest, claim, import, or logout
policy in the library.

The callback must await only `tx.table(...).get/set/delete` and `tx.local`
operations: no fetches, prompts, timers, hashing, or other database reads.
IndexedDB can auto-commit across unrelated asynchronous work; the API does not
provide a transaction keepalive or cross-database atomicity. Calls on the facade
are serialized, notifications publish after commit, and aborted transactions
roll back every staged mutation and local metadata write. Resolving `write()`
means durable local enqueueing, not server acknowledgement. Same-database
marker checks serialize competing tabs; independent device replicas are not a
distributed lock. See [the tenant cutover runbook](../../docs/runbooks/tenant-sync-cutover.md)
for the distinct one-off existing-data migration.

Protocol notes:

- Client uploads use dense mutation IDs (`1..N`) in `mutations[]` with
  `clientLastMutationID` watermarks.
- Replies return `lastMutationID` as an acknowledged prefix frontier.
- This client expects fresh local protocol storage (`syncProtocolVersion=4`).
  Existing initialized stores from older protocols are refused
  non-destructively (data is not wiped).

### Why the client uses an outbox and mutation IDs

The client keeps each local change in a durable outbox until the server
acknowledges it. The outbox stores the payloads that the client still needs to
send. A mutation ID gives each payload a dense position in that client's upload
sequence. The server acknowledges a complete prefix, such as IDs `1..5`.

A CRDT logical-clock version has a different purpose. It identifies the
change's logical position in the CRDT. Remote observations can make a client's
clock jump, so versions do not form a dense upload sequence. A version also
cannot replace the outbox because it does not store the change payload.

The client uses three separate pieces of state:

| State | Purpose |
| --- | --- |
| Outbox | Holds unacknowledged local change payloads for retry. |
| Mutation ID | Orders one client's uploads and lets the server acknowledge a complete prefix. |
| Logical-clock version | Identifies a change in CRDT ordering. |

When a local write occurs, the client stores the row change, advances its
logical clock, allocates a mutation ID, and adds the payload to the outbox in
one IndexedDB transaction. If the transaction fails, none of those changes
commit. This prevents a local change without a queued payload, or a skipped
mutation ID.

During sync, the client sends its pending outbox entries in order. The server
applies new entries and records the committed mutation prefix in one SQLite
transaction. If the server commits but the reply is lost, the client can retry
the same entries. The server recognizes their IDs and does not apply them a
second time. After a valid reply, the client removes only the acknowledged
prefix from the outbox. It does not discard pending entries on a protocol or
state error.

The pull cursor tracks downloaded server changes. It is separate from the
upload acknowledgement, so upload progress does not imply pull progress.

```mermaid
sequenceDiagram
    participant App
    participant Client as Client database
    participant Outbox
    participant Server

    App->>Client: Write local change
    Client->>Client: Allocate mutation ID and clock version
    Client->>Outbox: Store change payload atomically
    Note over Client,Outbox: Failed transaction means no write and no ID consumed

    Client->>Server: POST /v4/sync: tenant, pending IDs and pull cursor
    Server->>Server: Check order and apply new mutations
    Server->>Server: Commit effects and mutation watermark atomically
    Server-->>Client: lastMutationID and pulled changes
    Client->>Client: Validate reply and apply pulled changes
    Client->>Outbox: Retire acknowledged prefix atomically

    Note over Client,Server: If the reply is lost, retry the same outbox entries
    Server->>Server: Ignore already-committed mutation IDs
```

## 9. Client id rules (multi-device)

Each local replica has a `clientId`. The library sets this with
`crypto.randomUUID` on first open and stores it in IndexedDB.

The server treats `(clientId, version)` as unique per tenant
(`dbName` + user). Two different ops must never share the same pair with
different payloads.

Do this:

- Let the default `clientId` stand in production apps.
- Give each browser profile, device, and simulator its own store and id.

Do not do this:

- Reuse one `clientId` across two live replicas of the same tenant.
- Derive `clientId` only from `dbName`.
- Wipe IndexedDB and keep the old `clientId`. Mint a new id after a wipe.

Tests and simulators may pin an id:

```ts
const db = await newDatabase("golf")
  .addTable("clubs", {})
  .withClientId("test-client-1")
  .build()
  .open();

console.log(db.clientId); // "test-client-1"
```

If two replicas collide on a dot with different data, the server fails the
request on purpose. That turns a silent merge bug into a loud sync error.

## 10. Full example

```ts
import {
  newDatabase,
  above,
  desc,
  type TableChangeEvent,
} from "@maxhill/syncdb";

async function main() {
  const db = await newDatabase("notes-app")
    .addTable("notes", {
      byUpdatedAt: ["updatedAt"],
      byTitle: ["title"],
    })
    .withSyncRemote("https://sync.example.com/v4/sync", { tenantId: selectedTenantId })
    .withSyncHeaders(async () => ({
      Authorization: `Bearer ${await getAccessToken()}`,
    }))
    .build()
    .open();

  const notes = db.table("notes");

  notes.subscribe((event: TableChangeEvent) => {
    if (event.source === "remote") {
      void redrawList();
    }
  });

  const id = crypto.randomUUID();
  await notes.set(id, {
    title: "Buy milk",
    updatedAt: new Date().toISOString(),
    done: false,
  });

  await notes.set(id, { done: true });

  for await (const note of notes.index("byUpdatedAt").query(desc)) {
    console.log(note.title, note.updatedAt);
  }

  for await (const note of notes.index("byTitle").query(above("A"))) {
    console.log(note.title);
  }

  try {
    await db.sync();
  } catch (error) {
    console.warn("sync failed", error);
  }

  await db.close();
}
```

## 11. Storage model (short)

You do not open object stores by hand. The library keeps:

| Store | Role |
| --- | --- |
| CRDT rows | Authoritative field-level CRDT state |
| Materialised rows | Queryable plain objects after conflict rules |
| Indexes | Secondary keys for range scans |
| Operation log | Local ops waiting for sync |
| Client state | `clientId`, clocks, sync cursor |

Writes go to CRDT state, then materialise, then update indexes. `sync()`
exchanges operation logs with the server and applies remote ops the same way.

## 12. Status

Done:

- LWW / OR-Map CRDT ops with tombstones
- Local table API (`get`, `set`, `delete`, `query`)
- Declared indexes and index queries
- Typed rows through decoders, and relations with `include`
- Client/server sync protocol
- Table and database change subscriptions (`local` / `remote`)
- Selected database lifetime, managed sync, health, and receipt-covering flush

Later / partial:

- Richer query helpers and views
- Alternate index backends

## 13. Exports you will use most

```ts
import {
  DatabaseClient,
  newDatabase,
  above,
  below,
  between,
  exact,
  asc,
  desc,
  isSyncError,
  SyncErrorCode,
  type TableChangeEvent,
  type ChangeSource,
  type SourceFilter,
  type RawRow,
  type DatabaseStatus,
  type SyncHealth,
  type SyncOutcome,
} from "@maxhill/syncdb";
```

Lower-level pieces (`Lifecycle`, `Sync`, stores) are exported for the
simulator and tests. App code should use `DatabaseClient`, `newDatabase`, and `Table`.
