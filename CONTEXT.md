# maxhill.me

Terms used in code, docs, and messages, and the words to avoid for each.

**App**: A deployable unit with source at `/apps/<name>/`.
_Avoid_: service (ambiguous), project, package.

**Service app**: An app deployed as an executable binary, run by systemd
behind Caddy. **Static app**: An app deployed as built HTML/JS/CSS that
Caddy serves.
_Avoid_: service (unqualified).

**/vps/**: The directory for everything that provisions and deploys the VPS.
_Avoid_: cicd/, ops/, infra/, deploy/.

**Upstream change**: A wake-up saying the server op log of a database scope
(tenant id plus database name) has advanced. It carries no operations; the client still pulls them with sync.
_Avoid_: push notification, sync event, live update.

**Client id**: The stable id of one local replica (one browser profile,
device, or simulator instance). Replicas of the same database scope never
share one.
_Avoid_: device id, session id, user id.

**Mutation id**: A position in one client's ordered sequence of local
changes. It is neither a CRDT logical clock nor a server change-stream
position.
_Avoid_: dot version, server version (for upload order).

**Mutation watermark**: The last committed mutation id in a client's
processed prefix, separate from its pull cursor.
_Avoid_: highest seen version.

**Local change**: A data change from a write on this replica.
_Avoid_: local event, write event.

**Remote change**: A data change applied from operations that sync
returned from other replicas.
_Avoid_: remote event, pull event.
