type auth = {
  issuer : string;
  audiences : string list;  (** Accepted [aud] claims: one per client app. *)
  allowed_algs : Jose.Jwa.alg list;
}

type t = {
  port : int;
  db_path : string;
  log_level : Logs.level option;
  checkpoint_threshold_operations : int option;
  checkpoint_threshold_bytes : int option;
  auth : auth;
  admin_tenant_id : string option;
      (** The one tenant that may read [GET /admin/databases]. None: nobody. *)
}

(** [init ?getenv ()] reads config from environment variables via [getenv]
    (default: {!Sys.getenv_opt}). Tests pass a lookup function; prod relies on
    systemd's [EnvironmentFile=]. Raises {!Failure} on missing required vars
    or invalid values. *)
val init : ?getenv:(string -> string option) -> unit -> t
