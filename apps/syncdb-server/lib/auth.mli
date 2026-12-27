type error =
  | Missing_authorization_header
  | Malformed_authorization_header
  | Invalid_or_expired_token
  | Token_algorithm_not_allowed
  | Token_issuer_mismatch
  | Token_audience_mismatch
  | Token_missing_user_id_claim

type user = { id : string }

type t

val error_to_string : error -> string

val create
  :  Eio_unix.Stdenv.base
  -> sw:Eio.Switch.t
  -> issuer_url:string
  -> audiences:string list
  -> allowed_algs:Jose.Jwa.alg list
  -> (t, string) result

val create_from_jwks
  :  ?issuer:string
  -> ?audiences:string list
  -> ?allowed_algs:Jose.Jwa.alg list
  -> Jose.Jwks.t
  -> t

val validate_bearer : t -> string option -> (user, error) result

type membership = Allowed | Denied | Unavailable

type tenant_lookup = Tenant_ids of string list | Unauthorized | Unavailable

(** Ask auth's [/me/roles], with the caller's own Authorization header, for
    the tenant ids the caller belongs to. *)
val list_tenant_ids
  :  Eio_unix.Stdenv.base
  -> sw:Eio.Switch.t
  -> issuer_url:string
  -> authorization:string
  -> tenant_lookup

val check_tenant_member
  : Eio_unix.Stdenv.base
  -> sw:Eio.Switch.t
  -> issuer_url:string
  -> tenant_id:string
  -> authorization:string
  -> membership

(** Ask auth's [/me/roles], with the caller's own Authorization header, whether
    the caller is a member of [tenant_id]. Any failure counts as not a member. *)
val is_tenant_member
  :  Eio_unix.Stdenv.base
  -> sw:Eio.Switch.t
  -> issuer_url:string
  -> tenant_id:string
  -> authorization:string
  -> bool
