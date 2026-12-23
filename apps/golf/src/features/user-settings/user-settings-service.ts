/**
 * Generic key-value settings service backed by the user_settings CRDT table.
 * Settings sync across devices automatically.
 */

import { DBInterface } from "../../db";
import { KVWrapper } from "../../utils";

export class UserSettingsService {
  kv: KVWrapper<unknown>;

  constructor(db: DBInterface) {
    const table = db.table("user_settings");
    this.kv = new KVWrapper(table);
  }
}
