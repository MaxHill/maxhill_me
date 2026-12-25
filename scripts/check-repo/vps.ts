import assert from "node:assert/strict";
import { type Repo, type Violation, violation } from "./repo.ts";

const BOOTSTRAP = "vps/bootstrap-remote.ts";
const SUDOERS = "vps/sudoers.deploy";
const ROOT_MISE = "mise.toml";
const INSTALLED_EXTENSIONS = [".service", ".timer", ".caddy", ".conf"];

/** App kinds follow from the files in vps/ (there is no manifest), so they cannot drift. */
export function vpsApps(repo: Repo): { service: string[]; static: string[] } {
	const directories = new Set(repo.files.filter((file) => /^vps\/[^/]+\/deploy\.ts$/u.test(file))
		.map((file) => file.split("/")[1]));
	const service = [...directories].filter((app) => repo.has(`vps/${app}/${app}.service`));
	const staticApps = [...directories].filter((app) => !service.includes(app)
		&& repo.files.some((file) => file.startsWith(`vps/${app}/`) && file.endsWith(".caddy")));
	assert(service.every((app) => !staticApps.includes(app)));
	assert(directories.size >= service.length + staticApps.length);
	return { service: service.sort(), static: staticApps.sort() };
}

/** Root mise.toml sections, keyed by task name, so "deploy:sync" maps to its body. */
function miseTasks(source: string): Map<string, string> {
	const tasks = new Map<string, string>();
	for (const section of source.split(/^(?=\[)/mu)) {
		const header = /^\[tasks\.(?:"([^"]+)"|([\w:-]+))\]/u.exec(section);
		if (header) {
			tasks.set(header[1] ?? header[2], section);
		}
	}
	assert(tasks.size > 0, "Root mise.toml has no tasks");
	assert(![...tasks.keys()].some((name) => name.length === 0));
	return tasks;
}

/** The add-app runbook as a check: everything one app needs outside vps/<app>/. */
function checkAppWiring(repo: Repo, app: string, kind: "service" | "static"): Violation[] {
	const bootstrap = repo.read(BOOTSTRAP);
	const tasks = miseTasks(repo.read(ROOT_MISE));
	const found: Violation[] = [];
	const bootstrapApps = /const apps = \[([^\]]*)\]/u.exec(bootstrap)?.[1] ?? "";
	if (!bootstrapApps.includes(`"${app}"`)) {
		found.push(violation("vps-wiring", `${app}:app-dirs`, `Add "${app}" to \`const apps\` `
			+ `in ${BOOTSTRAP} so bootstrap creates /opt/${app} and /etc/${app} for deploy.`));
	}
	if (!repo.has(`vps/${app}/deploy-remote.ts`)) {
		found.push(violation("vps-wiring", `${app}:deploy-remote`, `vps/${app}/deploy-remote.ts is `
			+ `missing. Copy it from vps/${kind === "service" ? "auth" : "site"}/ and adjust paths.`));
	}
	const appMise = `apps/${app}/mise.toml`;
	if (!repo.has(appMise) || !repo.read(appMise).includes(`vps/${app}/deploy.ts`)) {
		found.push(violation("vps-wiring", `${app}:app-deploy`, `The deploy task in ${appMise} `
			+ `should run \`pnpm exec tsx ../../vps/${app}/deploy.ts\`.`));
	}
	const rootTask = [...tasks].find(([name, body]) => name.startsWith("deploy:")
		&& body.includes(`"//apps/${app}:deploy"`))?.[0];
	if (!rootTask) {
		found.push(violation("vps-wiring", `${app}:root-task`, `Add [tasks."deploy:${app}"] with `
			+ `depends = ["//apps/${app}:deploy"] to ${ROOT_MISE}.`));
	} else if (!tasks.get("deploy")?.includes(`mise run ${rootTask}`)) {
		found.push(violation("vps-wiring", `${app}:deploy-all`, `The root \`deploy\` task in `
			+ `${ROOT_MISE} must run \`mise run ${rootTask}\`, which CI runs after pushes to main.`));
	}
	assert(["service", "static"].includes(kind));
	assert(found.every((item) => item.key.startsWith(`${app}:`)));
	return found;
}

/** Service apps restart through one narrow sudo grant and start at boot. */
function checkServiceGrants(repo: Repo, app: string): Violation[] {
	const sudoers = repo.read(SUDOERS);
	const bootstrap = repo.read(BOOTSTRAP);
	const found: Violation[] = [];
	if (!sudoers.includes(`NOPASSWD: /bin/systemctl restart ${app}.service\n`)) {
		found.push(violation("vps-wiring", `${app}:sudo`, `Add \`deploy ALL=(root) NOPASSWD: `
			+ `/bin/systemctl restart ${app}.service\` to ${SUDOERS}. No wildcards or ALL.`));
	}
	const enabled = [...bootstrap.matchAll(/systemctl enable [^`]*/gu)].map((match) => match[0]);
	if (!enabled.some((line) => line.split(/\s+/u).includes(`${app}.service`))) {
		found.push(violation("vps-wiring", `${app}:enable`, `Add ${app}.service to the `
			+ `\`systemctl enable\` line in ${BOOTSTRAP}.`));
	}
	assert(app.length > 0);
	assert(found.length <= 2);
	return found;
}

/** Each unit, timer, Caddy site, and config file in vps/ must be installed by bootstrap. */
function checkInstalledFiles(repo: Repo): Violation[] {
	const bootstrap = repo.read(BOOTSTRAP);
	const found = repo.files
		.filter((file) => file.startsWith("vps/")
			&& INSTALLED_EXTENSIONS.some((extension) => file.endsWith(extension)))
		.filter((file) => !bootstrap.includes(`\${V}/${file.slice("vps/".length)}`))
		.map((file) => violation("vps-wiring", `${file}:install`, `${file} is never installed. Add `
			+ `an \`install -m 644\` line for it to ${BOOTSTRAP}.`));
	assert(bootstrap.includes("const V = "), "bootstrap-remote.ts must define V");
	assert(found.every((item) => item.rule === "vps-wiring"));
	return found;
}

/** The remove-app runbook as a check: no grants or directories for apps that are gone. */
function checkLeftovers(repo: Repo): Violation[] {
	const units = new Set(repo.files.filter((file) => /^vps\/.*\.service$/u.test(file))
		.map((file) => file.split("/").at(-1)?.replace(".override", "")));
	const found = [...repo.read(SUDOERS).matchAll(/([\w@-]+\.service)/gu)]
		.filter((match) => !units.has(match[1]))
		.map((match) => violation("vps-wiring", `${match[1]}:stale-sudo`, `${SUDOERS} grants `
			+ `${match[1]}, but no unit file for it exists in vps/. Remove the line.`));
	const listed = /const apps = \[([^\]]*)\]/u.exec(repo.read(BOOTSTRAP))?.[1] ?? "";
	for (const match of listed.matchAll(/"([\w-]+)"/gu)) {
		if (!repo.files.some((file) => file.startsWith(`vps/${match[1]}/`))) {
			found.push(violation("vps-wiring", `${match[1]}:stale-app`, `${BOOTSTRAP} lists `
				+ `"${match[1]}", but vps/${match[1]}/ does not exist. Remove it.`));
		}
	}
	assert(units.size > 0);
	assert(found.every((item) => item.rule === "vps-wiring"));
	return found;
}

/** CONTEXT.md names today's apps by kind; keep those lists equal to what vps/ deploys. */
export function checkContextAppLists(repo: Repo): Violation[] {
	if (!repo.has("CONTEXT.md")) {
		return [];
	}
	const apps = vpsApps(repo);
	const context = repo.read("CONTEXT.md");
	const expected: [string, string[]][] = [
		["App", [...apps.service, ...apps.static]],
		["Service app", apps.service],
		["Static app", apps.static],
	];
	const found: Violation[] = [];
	for (const [term, names] of expected) {
		const paragraph = context.split(/\n\n/u).find((text) => text.startsWith(`**${term}**`)) ?? "";
		const today = paragraph.split("Today:")[1]?.split(/\.\s/u)[0] ?? "";
		const listed = [...today.matchAll(/`([\w-]+)`/gu)].map((match) => match[1]).sort();
		if (listed.join() !== [...names].sort().join()) {
			found.push(violation("context-app-lists", term, `CONTEXT.md "${term}" lists today's apps `
				+ `as [${listed.join(", ")}], but vps/ deploys [${[...names].sort().join(", ")}].`));
		}
	}
	assert(expected.length === 3);
	assert(found.length <= expected.length);
	return found;
}

export function checkVpsWiring(repo: Repo): Violation[] {
	const apps = vpsApps(repo);
	const found = [
		...apps.service.flatMap((app) => [
			...checkAppWiring(repo, app, "service"), ...checkServiceGrants(repo, app),
		]),
		...apps.static.flatMap((app) => checkAppWiring(repo, app, "static")),
		...checkInstalledFiles(repo),
		...checkLeftovers(repo),
	];
	assert(apps.service.length + apps.static.length > 0, "No deployable apps found in vps/");
	assert(found.every((item) => item.message.length > 0));
	return found;
}
