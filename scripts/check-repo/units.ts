import assert from "node:assert/strict";
import { type Repo, type Violation, violation } from "./repo.ts";

const ON_FAILURE = "OnFailure=alert-on-failure@%n.service";

/** Lines of one `[Section]` in a systemd unit. */
function unitSection(source: string, name: string): string[] {
	const sections = source.split(/^(?=\[)/mu);
	const section = sections.find((text) => text.startsWith(`[${name}]`)) ?? "";
	assert(sections.length > 0);
	assert(typeof section === "string");
	return section.split("\n").slice(1).map((line) => line.trim());
}

/**
 * systemd ignores OnFailure= outside [Unit] without a warning, and
 * services read secrets from /etc/<app>/<app>.prod.env, decrypted from a committed file.
 */
function checkUnit(repo: Repo, file: string): Violation[] {
	const source = repo.read(file);
	const found: Violation[] = [];
	if (!unitSection(source, "Unit").includes(ON_FAILURE)) {
		const misplaced = unitSection(source, "Service").some((line) => line.startsWith("OnFailure="));
		found.push(violation("systemd-units", `${file}:on-failure`, misplaced
			? `${file}: move OnFailure= into [Unit]. systemd silently ignores it in [Service].`
			: `${file}: add \`${ON_FAILURE}\` to [Unit] so a failure sends an alert.`));
	}
	for (const line of unitSection(source, "Service")) {
		const environment = /^EnvironmentFile=\/etc\/([\w-]+)\/([\w-]+)\.prod\.env$/u.exec(line);
		if (line.startsWith("EnvironmentFile=") && !environment) {
			found.push(violation("systemd-units", `${file}:env-path`, `${file}: use `
				+ "EnvironmentFile=/etc/<app>/<app>.prod.env (docs/vps.md, Config convention)."));
		} else if (environment && !repo.has(`vps/${environment[1]}/${environment[2]}.prod.enc.env`)) {
			found.push(violation("systemd-units", `${file}:env-source`, `${file} loads `
				+ `${line.slice(16)}, but vps/${environment[1]}/${environment[2]}.prod.enc.env does `
				+ `not exist. Create it with \`sops edit\`.`));
		}
	}
	assert(file.endsWith(".service"));
	assert(found.every((item) => item.key.startsWith(file)));
	return found;
}

export function checkUnits(repo: Repo): Violation[] {
	// Templates such as alert-on-failure@.service are the alert target, not alerting units.
	const units = repo.files.filter((file) => file.startsWith("vps/") && file.endsWith(".service")
		&& !file.endsWith("@.service"));
	const found = units.flatMap((file) => checkUnit(repo, file));
	assert(units.length > 0, "Expected systemd units under vps/");
	assert(found.every((item) => item.message.length > 0));
	return found;
}
