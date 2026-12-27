(* ------------------------------------------------------------------------ *)
(* Types *)
(* ------------------------------------------------------------------------  *)
type connection = (module Caqti_eio.CONNECTION)

type world = {
  mutable clients : Client.t list;
  frng : FRNG.t;
  mutable step_n : int;
  db_conn : connection;
  clock : [ `Clock of float ] Eio.Resource.t;
  action_timeout : float;
  tenant_id : string;
  db_name : string;
  mutable last_max_server_version : int64 option;
  coverage : Coverage.t;
}

(* ------------------------------------------------------------------------ *)
(* Utils *)
(* ------------------------------------------------------------------------  *)
let ( let* ) = Result.bind

let wait_for_response ~(client : Client.t) ~world ~action =
  Eio.Time.with_timeout world.clock world.action_timeout (fun () ->
      let message = Eio.Stream.take client.inbox in
      Option.iter (fun reference ->
        let expected = Eio.Stream.take reference.Client.inbox in
        let matches = match message, expected with
          | Client.Snapshot actual, Client.Snapshot expected ->
              client.snapshot_checks <- client.snapshot_checks + 1;
              Yojson.Safe.sort actual = Yojson.Safe.sort expected
          | _ -> message = expected in
        if not matches then failwith (Printf.sprintf
          "COMPACTION_CLIENT_MISMATCH: step=%d action=%s" world.step_n action)) client.reference;
      Result.Ok message)
  |> Result.map_error (fun _e ->
      failwith
        (Printf.sprintf
           "SIM_TIMEOUT: step=%d action=%s timeout=%.3fs \
            waiting_for_client_message"
           world.step_n action world.action_timeout))
