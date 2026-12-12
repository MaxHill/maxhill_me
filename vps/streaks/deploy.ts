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

const VPS_HOST = requireVpsHost("deploy:streaks");

for (const line of (await readFile("vps/streaks/streaks.build.env", "utf8")).split(/\r?\n/)) {
	const trimmed = line.trim();
	if (!trimmed || trimmed.startsWith("#")) {continue;}
	const eq = trimmed.indexOf("=");
	if (eq <= 0) {continue;}
	const key = trimmed.slice(0, eq).trim();
	const value = trimmed.slice(eq + 1).trim();
	process.env[key] = value;
}

const sha = await gitShortSha();
const releaseDir = `/opt/streaks/releases/${sha}`;
const remoteRunnerPath = "/tmp/streaks-deploy-remote";

await $`mkdir -p vps/streaks/dist`;
await compileLinuxBinary("vps/streaks/deploy-remote.ts", "vps/streaks/dist/deploy-remote");

await withCwd("apps/streaks", async () => {
	await $`pnpm exec vite build`;
});

await $`ssh -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=5 -o \
  ServerAliveCountMax=3 deploy@${VPS_HOST} ${`mkdir -p ${releaseDir}`}`;
await $`rsync -a --delete -e ${SSH_TRANSPORT} apps/streaks/dist/ deploy@${VPS_HOST}:${releaseDir}/`;
await $`rsync -e ${SSH_TRANSPORT} vps/streaks/dist/deploy-remote \
  deploy@${VPS_HOST}:${remoteRunnerPath}`;
await runRemoteBinaryAndCleanup({
	host: VPS_HOST,
	remotePath: remoteRunnerPath,
	remoteArguments: [releaseDir],
	useSshOptions: true,
});

console.log(`streaks deployed at ${sha}`);
