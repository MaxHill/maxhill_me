import type { DB, Fragment, Project, Task } from "./db";

type Row = Task | Project | Fragment;
type Table = "tasks" | "projects" | "fragments";

function hex(text: string, descending = false) {
  let result = "";
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    result += (descending ? 0xffff - code : code).toString(16).padStart(4, "0");
  }
  return result;
}

function rank(row: Row, table: Table, projectId: string | null) {
  const manual = projectId ? row.projectPosition?.projectId === projectId &&
    row.projectPosition.value : row.position;
  // Existing rows need no migration. Project titles use a case- and accent-insensitive
  // key; tasks and fragments start newest first.
  const label = table === "projects" && "title" in row ?
    hex(row.title.normalize("NFKD").toLowerCase().replace(/\p{Mark}/gu, ""))
    : hex(row.createdAt, true);
  return manual || `8${label}0000${hex(row._key)}8`;
}

export function ordered<T extends Row>(rows: T[], table: Table, projectId: string | null = null) {
  return rows.map((row) => ({ row, key: rank(row, table, projectId) }))
    .sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 :
      a.row._key.localeCompare(b.row._key)).map(({ row }) => row);
}

// Fractional positions, as in Streaks, using hex digits instead of JS floats so
// repeated inserts don't exhaust the gap. A row-specific suffix breaks ties when
// separate replicas move different rows into the same gap.
function between(lower: string, upper: string, key: string) {
  let prefix = "";
  for (let index = 0; ; index++) {
    const lo = Number.parseInt(lower[index] ?? "0", 16);
    const hi = Number.parseInt(upper[index] ?? "f", 16);
    if (hi - lo > 1) {
      return prefix + Math.floor((lo + hi) / 2).toString(16) + hex(key) + "8";
    }
    prefix += lo.toString(16);
    if (hi > lo) { upper = ""; }
  }
}

function membership(row: Row) {
  return "status" in row ? [row.projectId, row.status].join(":") :
    "archived" in row ? [row.projectId, row.archived].join(":") : "";
}

export async function moveRow(options: {
  db: DB; table: Table; projectId: string | null;
  rows: Row[]; source: Row; target: Row; after: boolean;
}) {
  const { db, table, projectId, rows, source, target, after } = options;
  if (projectId && (!("projectId" in source) || source.projectId !== projectId)) {
    throw new Error("The list changed. Try the move again.");
  }
  const others = rows.filter((row) => row._key !== source._key);
  const index = others.findIndex((row) => row._key === target._key);
  if (index < 0) { return; }
  const insertion = index + Number(after);
  const before = others[insertion - 1];
  const next = others[insertion];
  const lower = before ? rank(before, table, projectId) : "";
  const upper = next ? rank(next, table, projectId) : "";
  if (lower && upper && lower >= upper) { throw new Error("Try the move again after sync."); }
  const position = between(lower, upper, source._key);
  await db.write(async (tx) => {
    const items = tx.table(table);
    for (const expected of new Set([source, before, next])) {
      if (!expected) { continue; }
      const current = await items.get(expected._key);
      if (!current || membership(current) !== membership(expected) ||
        rank(current, table, projectId) !== rank(expected, table, projectId)) {
        throw new Error("The list changed. Try the move again.");
      }
    }
    const change = projectId ? { projectPosition: { projectId, value: position } } : { position };
    await items.set(source._key, change);
  });
}
