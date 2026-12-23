/** Abort a failed transaction without masking an error if it already ended. */
export function abortFailedTransaction(transaction: IDBTransaction): void {
  try {
    transaction.abort();
  } catch {
    /* The original failure must reach the caller. */
  }
}

/** Attach before issuing requests: request success is not transaction commit. */
export function transactionDone(tx: IDBTransaction): Promise<void> {
  const done = new Promise<void>((resolve, reject) => {
    tx.addEventListener("complete", () => resolve(), { once: true });
    tx.addEventListener("abort", () => reject(tx.error ?? new Error("Transaction aborted")), {
      once: true,
    });
  });
  void done.catch(() => {});
  return done;
}

/**
 * Wrap a IDBRequest<IDBCursorWithValue> in a async Iterator for convenience
 * @param request - IDBRequest to iterate over
 * @returns AsyncIterableIterator over the result
 */
export function asyncCursorIterator<T>(
  request: IDBRequest<IDBCursorWithValue | null>,
): AsyncIterableIterator<T> {
  return (async function* () {
    let cursor: IDBCursorWithValue | null = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

    while (cursor) {
      yield cursor.value as T;
      cursor = await new Promise<IDBCursorWithValue | null>((resolve, reject) => {
        cursor!.continue();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    }
  })();
}
