let ok = function Ok x -> x | Error _ -> failwith "request failed"
let hash parts = Digestif.SHA256.(to_hex (digest_string (String.concat "|" parts)))

let token key person =
  let payload = Jose.Jwt.empty_payload |> fun p ->
    Jose.Jwt.add_claim "sub" (`String person) p |> fun p ->
    Jose.Jwt.add_claim "exp" (`Int (int_of_float (Unix.time ()) + 3600)) p in
  "Bearer " ^ Jose.Jwt.to_string (ok (Jose.Jwt.sign ~payload key))

let packet tenant client row =
  let mutations = match row with None -> [] | Some key -> [`Assoc [
    ("id", `Int 1); ("operation", `Assoc [("type", `String "setRow");
      ("tableName", `String "objects"); ("rowKey", `String key);
      ("fields", `Assoc [("title", `String key)]);
      ("dot", `Assoc [("clientId", `String client); ("version", `Int 0)])])]] in
  let fields = [("protocolVersion", `Int 3); ("clientId", `String client);
    ("dbName", `String "work"); ("clientLastMutationID", `Int 0);
    ("lastSeenServerVersion", `Int (-1)); ("mutations", `List mutations)] in
  let request = ok (Sync.Sync_engine.decode_sync_request
    (Yojson.Safe.to_string (`Assoc (("requestHash", `String "") :: fields)))) in
  let digest = Sync.Sync_engine.hash_sync_request request in
  `Assoc (("wireVersion", `Int 4) :: ("tenantId", `String tenant) ::
    ("requestHash", `String digest) :: ("scopeHash", `String (hash [tenant; digest])) :: fields)

let () =
  Eio_main.run @@ fun env ->
  let filename = Filename.temp_file "tenant-http-" ".db" in
  Fun.protect ~finally:(fun () -> Unix.unlink filename) @@ fun () ->
  Eio.Switch.run @@ fun sw ->
  let key = Jose.Jwk.make_oct "isolated-test-key" in
  let alice = token key "alice" and bob = token key "bob" in
  let bob_denied = ref false and unavailable = ref false in
  let pool = ok (Caqti_eio_unix.connect_pool ~sw
    ~stdenv:(env :> Caqti_eio.stdenv) (Sync.Repository.sqlite_uri filename)) in
  assert (Sync.Repository.init_schema_with_pool pool = Ok ());
  let context = Sync.Server.{ db_pool = pool;
    auth = Sync.Auth.create_from_jwks { Jose.Jwks.keys = [Jose.Jwk.pub_of_priv key] };
    event_hub = Sync.Event_hub.init (); clock = Eio.Stdenv.clock env;
    checkpoint_threshold_operations = None; checkpoint_threshold_bytes = None;
    is_admin = (fun _ -> false);
    membership = (fun ~tenant_id:_ ~authorization ->
      if !unavailable then Sync.Auth.Unavailable
      else if !bob_denied && authorization = bob then Sync.Auth.Denied
      else Sync.Auth.Allowed);
    tenant_ids = (fun ~authorization ->
      if !unavailable then Sync.Auth.Unavailable
      else if authorization = bob then Sync.Auth.Tenant_ids [ "team" ]
      else if authorization = alice then Sync.Auth.Tenant_ids [ "team"; "other" ]
      else Sync.Auth.Unauthorized) } in
  let port = 41237 in
  Eio.Fiber.fork_daemon ~sw (fun () ->
    Sync.Server.start env ~sw ~port ~context; `Stop_daemon);
  Eio.Fiber.yield ();
  let uri path = Uri.of_string (Printf.sprintf "http://localhost:%d%s" port path) in
  let post ?(path="/v4/sync") auth body =
    let response = ok (Piaf.Client.Oneshot.post ~sw ~headers:["authorization", auth]
      ~body:(Piaf.Body.of_string (Yojson.Safe.to_string body)) env (uri path)) in
    (Piaf.Status.to_code (Piaf.Response.status response),
      Yojson.Safe.from_string (ok (Piaf.Body.to_string (Piaf.Response.body response)))) in
  let get ?auth path =
    let headers = match auth with None -> [] | Some header -> [ ("authorization", header) ] in
    let response = ok (Piaf.Client.Oneshot.get ~sw ~headers env (uri path)) in
    (Piaf.Status.to_code (Piaf.Response.status response),
      Yojson.Safe.from_string (ok (Piaf.Body.to_string (Piaf.Response.body response)))) in
  let operations body = Yojson.Safe.Util.(body |> member "operations" |> to_list) in
  let databases body = Yojson.Safe.Util.(body |> member "databases" |> to_list) in
  assert (fst (post alice (packet "team" "writer-a" (Some "from-alice"))) = 200);
  let status, response = post bob (packet "team" "reader-b" None) in
  assert (status = 200 && List.length (operations response) = 1);
  assert (fst (post bob (packet "team" "writer-b" (Some "from-bob"))) = 200);
  assert (List.length (operations (snd (post alice (packet "team" "reader-a" None)))) = 2);
  assert (operations (snd (post alice (packet "other" "isolated" None))) = []);
  assert (fst (get "/databases") = 401);
  let bob_db_status, bob_db_body = get ~auth:bob "/databases" in
  assert (bob_db_status = 200);
  assert (
    match databases bob_db_body with
    | [ entry ] ->
        Yojson.Safe.Util.member "tenantId" entry = `String "team"
        && Yojson.Safe.Util.member "dbName" entry = `String "work"
        && Yojson.Safe.Util.member "clients" entry = `Int 4
    | _ -> false);
  let alice_db_status, alice_db_body = get ~auth:alice "/databases" in
  assert (alice_db_status = 200 && List.length (databases alice_db_body) = 2);
  bob_denied := true;
  assert (fst (post bob (packet "team" "denied" (Some "must-not-write"))) = 403);
  unavailable := true;
  assert (fst (post alice (packet "team" "unavailable" (Some "must-not-write"))) = 503);
  assert (fst (get ~auth:bob "/databases") = 503);
  unavailable := false; bob_denied := false;
  assert (List.length (operations (snd (post alice (packet "team" "verify" None)))) = 2);
  assert (fst (post ~path:"/v3/sync" alice (packet "team" "old" None)) = 410);
  assert (fst (post alice (`Assoc [("protocolVersion", `Int 3)])) = 400);
  let stream = ok (Piaf.Client.Oneshot.get ~sw ~headers:["authorization", bob] env
    (uri "/subscribe/work?tenantId=team&clientId=stream-b")) in
  assert (Piaf.Status.to_code (Piaf.Response.status stream) = 200);
  bob_denied := true;
  assert (fst (post alice (packet "team" "wake" (Some "wake-row"))) = 200);
  let ended = Eio.Time.with_timeout (Eio.Stdenv.clock env) 3.0 (fun () ->
    Ok (Piaf.Body.to_string (Piaf.Response.body stream))) in
  assert (match ended with Ok (Ok _) -> true | _ -> false)
