type connection = (module Caqti_eio.CONNECTION)
type pool = (connection, Caqti_error.t) Caqti_eio.Pool.t

type db_crdt_operation = {
  server_version : int64;
  tenant_id : string;
  db_name : string;
  client_id : string;
  version : int64;
  op_type : string;
  table_name : string;
  row_key : string;
  field_key : string option;
  json_value : string option;
  version_vector : string option;
}

type client_state = {
  last_mutation_id : int64;
  last_client_version : int64;
}

(** One database a tenant has synced, without its contents. *)
type database_usage = {
  tenant_id : string;
  db_name : string;
  clients : int;  (** Devices (client ids) that have synced it. *)
}

type error =
  | Database of string
  | Migration_required
  | Duplicate_insert_conflict_missing_existing_row
  | Crdt_consistency_violation of { client_id : string; version : int64 }

val error_to_string : error -> string

(** The SQLite URI for the database file at [path]. A connection waits up to
    5 seconds for a lock held by another connection, such as Litestream's WAL
    checkpoint, instead of failing at once with SQLITE_BUSY. *)
val sqlite_uri : string -> Uri.t

val init_schema : connection -> (unit, error) result

(** Every tenant database that a client has synced, by tenant and name. *)
val list_databases : connection -> (database_usage list, error) result

(** Databases synced by any of [tenant_ids], sorted by tenant and name. *)
val list_databases_for_tenants
  :  connection
  -> tenant_ids:string list
  -> (database_usage list, error) result
val count_operations : connection -> tenant_id:string -> db_name:string -> (int, error) result
val insert_crdt_operation : connection -> db_crdt_operation -> (int64, error) result

val get_operations_since
  :  connection
  -> tenant_id:string
  -> db_name:string
  -> server_version:int64
  -> limit:int
  -> exclude_client_id:string
  -> (db_crdt_operation list, error) result

val get_max_server_version : connection -> tenant_id:string -> db_name:string -> (int64, error) result

val get_or_create_client_state
  :  connection
  -> tenant_id:string
  -> db_name:string
  -> client_id:string
  -> (client_state, error) result

val update_client_state
  :  connection
  -> tenant_id:string
  -> db_name:string
  -> client_id:string
  -> last_mutation_id:int64
  -> last_client_version:int64
  -> (unit, error) result

val get_row_prefix
  :  connection
  -> tenant_id:string
  -> db_name:string
  -> table_name:string
  -> row_key:string
  -> before_server_version:int64
  -> (db_crdt_operation list, error) result

val delete_row_prefix
  :  connection
  -> tenant_id:string
  -> db_name:string
  -> table_name:string
  -> row_key:string
  -> before_server_version:int64
  -> (unit, error) result

val with_transaction
  :  connection
  -> map_tx_error:(error -> 'e)
  -> (connection -> ('a, 'e) result)
  -> ('a, 'e) result

val init_schema_with_pool : pool -> (unit, error) result
val count_operations_with_pool : pool -> tenant_id:string -> db_name:string -> (int, error) result
