/** Explicit one-off migration of an ALREADY OWNED legacy replica, not Add local work. */
import { abortFailedTransaction, transactionDone } from "../../packages/syncdb/src/utils";

const stores = ["rows", "operations", "clientState"];
function request<T>(value: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    value.onsuccess = () => resolve(value.result);
    value.onerror = () => reject(value.error);
  });
}

async function capture(sourceName: string) {
  const source = await request(indexedDB.open(sourceName));
  try {
    const tx = source.transaction(stores, "readonly");
    const done = transactionDone(tx);
    const captured = await Promise.all(
      stores.map(async (name) => {
        const store = tx.objectStore(name);
        const indexes = Array.from(store.indexNames, (id) => {
          const index = store.index(id);
          return {
            name: id,
            keyPath: index.keyPath,
            unique: index.unique,
            multiEntry: index.multiEntry,
          };
        });
        const [keys, values] = await Promise.all([
          request(store.getAllKeys()),
          request(store.getAll()),
        ]);
        return {
          name,
          keyPath: store.keyPath,
          autoIncrement: store.autoIncrement,
          indexes,
          keys,
          values,
        };
      }),
    );
    await done;
    return captured;
  } finally {
    source.close();
  }
}

async function createReplica(
  destinationName: string,
  captured: Awaited<ReturnType<typeof capture>>,
) {
  const opening = indexedDB.open(destinationName);
  let created = false;
  opening.onupgradeneeded = () => {
    created = true;
    for (const store of captured) {
      const target = opening.result.createObjectStore(store.name, {
        keyPath: store.keyPath,
        autoIncrement: store.autoIncrement,
      });
      for (const index of store.indexes) {
        target.createIndex(index.name, index.keyPath, index);
      }
    }
  };
  const destination = await request(opening);
  try {
    if (!created) {
      throw new Error("Destination already exists; nothing overwritten");
    }
    const tx = destination.transaction(stores, "readwrite");
    const done = transactionDone(tx);
    try {
      for (const store of captured) {
        store.values.forEach((value, i) => {
          const target = tx.objectStore(store.name);
          if (store.keyPath === null) {
            target.put(value, store.keys[i]);
          } else {
            target.put(value);
          }
        });
      }
      tx.commit();
      await done;
    } catch (error) {
      abortFailedTransaction(tx);
      await done.catch(() => {});
      throw error;
    }
  } finally {
    destination.close();
  }
}

export async function prepareLegacyReplica(options: {
  sourceName: string;
  userId: string;
  tenantId: string;
  dbName: string;
}): Promise<string> {
  const { sourceName, userId, tenantId, dbName } = options;
  const destinationName = `${userId}:${tenantId}:${dbName}`;
  if (!userId || !tenantId || !dbName || sourceName === destinationName) {
    throw new Error("Explicit migration mapping required");
  }
  const databases = await indexedDB.databases();
  if (
    !databases.some((db) => db.name === sourceName) ||
    databases.some((db) => db.name === destinationName)
  ) {
    throw new Error("Source must exist and destination must be new");
  }
  const captured = await capture(sourceName);
  const rows = captured.find((store) => store.name === "rows")!.values;
  const owner =
    rows.find(
      (row) => row.table_name === "user_settings" && row.row_key === "db_owner_user_id",
    )?.fields?.value?.value ??
    rows.find((row) => row.table_name === "meta" && row.row_key === "owner")?.fields?.userID
      ?.value;
  if (owner !== userId) {
    throw new Error("Legacy replica owner does not match the explicit user");
  }
  await createReplica(destinationName, captured);
  return destinationName; // Original stays intact, including its pending edits.
}
