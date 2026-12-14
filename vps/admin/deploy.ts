#!/usr/bin/env -S npx tsx
import { $ } from "dax";
import { readFile } from "node:fs/promises";
import {
	SSH_TRANSPORT,
	chdirFromImportMeta,
	compileLinuxBinary,
	gitShortSha,
	requireVpsHost,
	runRemoteBinaryAndCleanup,
	withCwd,
} from "../utils.ts";

chdirFromImportMeta(import.meta.url, "../..");

const VPS_HOST = requireVpsHost("deploy:admin");

for (const line of (await readFile("vps/admin/admin.build.env", "utf8")).split(/\r?\n/)) {
	const trimmed = line.trim();
	if (!trimmed || trimmed.startsWith("#")) {continue;}
	const eq = trimmed.indexOf("=");
	if (eq <= 0) {continue;}
	const key = trimmed.slice(0, eq).trim();
	const value = trimmed.slice(eq + 1).trim();
	process.env[key] = value;
}

const sha = await gitShortSha();
const releaseDir = `/opt/admin/releases/${sha}`;
const remoteRunnerPath = "/tmp/admin-deploy-remote";

await $`mkdir -p vps/admin/dist`;
await compileLinuxBinary("vps/admin/deploy-remote.ts", "vps/admin/dist/deploy-remote");

await withCwd("apps/admin", async () => {
	await $`pnpm exec vite build`;
});

await $`ssh -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=5 -o \
  ServerAliveCountMax=3 deploy@${VPS_HOST} ${`mkdir -p ${releaseDir}`}`;
await $`rsync -a --delete -e ${SSH_TRANSPORT} apps/admin/dist/ deploy@${VPS_HOST}:${releaseDir}/`;
await $`rsync -e ${SSH_TRANSPORT} vps/admin/dist/deploy-remote \
  deploy@${VPS_HOST}:${remoteRunnerPath}`;
await runRemoteBinaryAndCleanup({
	host: VPS_HOST,
	remotePath: remoteRunnerPath,
	remoteArguments: [releaseDir],
	useSshOptions: true,
});

console.log(`admin deployed at ${sha}`);
