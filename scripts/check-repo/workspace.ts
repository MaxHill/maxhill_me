import assert from "node:assert/strict";
import { type Repo, type Violation, violation } from "./repo.ts";

const CANONICAL_TASKS = ["run", "test", "fuzz", "deploy"];
const PROJECT_MARKERS = ["package.json", "dune-project", "build.zig"];
const PLANNING_PREFIXES = [
	".scratch/", "plans/", "docs/agents/", "docs/issues/", "docs/prd-", "docs/design-brief-",
];

/** Every directory under apps/ or packages/ that its own toolchain treats as a project. */
export function projects(repo: Repo): string[] {
	const directories = new Set<string>();
	for (const file of repo.files) {
		const parts = file.split("/");
		if (parts.length === 3 && ["apps", "packages"].includes(parts[0])
			&& PROJECT_MARKERS.includes(parts[2])) {
			directories.add(`${parts[0]}/${parts[1]}`);
		}
	}
	assert(directories.size > 0, "Expected at least one project under apps/ or packages/");
	assert(![...directories].some((directory) => directory.includes("node_modules")));
	return [...directories].sort();
}

/** mise is the only task runner; projects expose exactly run, test, fuzz, deploy, in order. */
function checkMiseVerbs(repo: Repo): Violation[] {
	const found: Violation[] = [];
	for (const project of projects(repo)) {
		const file = `${project}/mise.toml`;
		if (!repo.has(file)) {
			found.push(violation("mise-verbs", file, `${file} is missing. Copy a sibling project's `
				+ `mise.toml and define the tasks ${CANONICAL_TASKS.join(", ")}.`));
			continue;
		}
		const tasks = [...repo.read(file).matchAll(/^\[tasks\.(?:"([^"]+)"|([\w:-]+))\]/gmu)]
			.map((match) => match[1] ?? match[2]);
		if (tasks.join() !== CANONICAL_TASKS.join()) {
			found.push(violation("mise-verbs", file, `${file} defines [${tasks.join(", ")}]; `
				+ `projects define exactly [${CANONICAL_TASKS.join(", ")}] in that order. Use `
				+ `"echo no-op" for a verb that does nothing.`));
		}
	}
	assert(found.every((item) => item.rule === "mise-verbs"));
	assert(CANONICAL_TASKS.length === 4);
	return found;
}

/** mise owns tasks, so package.json files declare no scripts. */
function checkPackageScripts(repo: Repo): Violation[] {
	const manifests = repo.files.filter((file) => /^(?:(?:apps|packages)\/[^/]+\/)?package\.json$/u
		.test(file));
	assert(manifests.includes("package.json"), "The root package.json must exist");
	const found = manifests
		.filter((file) => Object.keys(JSON.parse(repo.read(file)).scripts ?? {}).length > 0)
		.map((file) => violation("package-scripts", file, `${file} declares "scripts". Put the `
			+ `command in a mise task and call binaries with \`pnpm exec\`.`));
	assert(found.length <= manifests.length);
	return found;
}

/** AGENTS.md: durable plans live in GitHub Issues or Discussions, not in the repository. */
function checkPlanningFiles(repo: Repo): Violation[] {
	const found = repo.files
		.filter((file) => file === "PLAN.md"
			|| PLANNING_PREFIXES.some((prefix) => file.startsWith(prefix)))
		.map((file) => violation("planning-files", file, `${file} is a planning document. Put `
			+ "durable plans in a GitHub Discussion (exploratory) or Issue (actionable); keep "
			+ "PLAN.md as uncommitted scratch only."));
	assert(PLANNING_PREFIXES.every((prefix) => !prefix.startsWith("/")));
	assert(found.length <= repo.files.length);
	return found;
}

export function checkWorkspace(repo: Repo): Violation[] {
	const found = [
		...checkMiseVerbs(repo),
		...checkPackageScripts(repo),
		...checkPlanningFiles(repo),
	];
	assert(Array.isArray(found));
	assert(found.every((item) => item.message.length > 0));
	return found;
}
