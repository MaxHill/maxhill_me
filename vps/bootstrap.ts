#!/usr/bin/env -S npx tsx
import { $ } from "dax";
import {
  chdirFromImportMeta,
  compileLinuxBinary,
  requireVpsHost,
  runRemoteBinaryAndCleanup,
} from "./utils.ts";

chdirFromImportMeta(import.meta.url, "..");

const VPS_HOST = requireVpsHost("bootstrap");

await $`mkdir -p vps/dist`;
await compileLinuxBinary("vps/bootstrap-remote.ts", "vps/dist/bootstrap-remote");

await $`ssh ubuntu@${VPS_HOST} 'sudo mkdir -p /opt/bootstrap/vps'`;
// Build output and local dev env files are not config; --delete-excluded also
// removes copies that earlier runs uploaded.
const rsyncArgs = [
  "-a", "--delete", "--exclude=dist/", "--exclude=*.dev.env", "--delete-excluded",
  "--rsync-path=sudo rsync",
];
await $`rsync ${rsyncArgs} vps/ ubuntu@${VPS_HOST}:/opt/bootstrap/vps/`;

await $`rsync vps/dist/bootstrap-remote ubuntu@${VPS_HOST}:/tmp/bootstrap-remote`;
await runRemoteBinaryAndCleanup({
  host: VPS_HOST,
  user: "ubuntu",
  remotePath: "/tmp/bootstrap-remote",
  sudo: true,
});
