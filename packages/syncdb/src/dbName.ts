import { assert } from "@maxhill/stdx";

export function assertValidDbName(dbName: string): void {
  assert(/^[A-Za-z0-9_-]{1,64}$/.test(dbName), "Invalid dbName: must match ^[A-Za-z0-9_-]{1,64}$");
}
