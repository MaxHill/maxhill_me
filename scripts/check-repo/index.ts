import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkDesign } from "./design.ts";
import { KNOWN } from "./known.ts";
import { Repo, type Violation } from "./repo.ts";
import { checkUnits } from "./units.ts";
import { checkContextAppLists, checkVpsWiring } from "./vps.ts";
import { checkWorkspace } from "./workspace.ts";

// Usage: tsx scripts/check-repo/index.ts [--root <checkout>] [--json] [--all]
//   --json prints every violation, including known ones, for tools such as the guidance eval.
//   --all  reports known violations too.
const parameters = process.argv.slice(2);
const rootIndex = parameters.indexOf("--root");
const root = rootIndex >= 0
	? resolve(parameters[rootIndex + 1])
	: resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function runChecks(repo: Repo): Violation[] {
	const found = [
		...checkWorkspace(repo),
		...checkVpsWiring(repo),
		...checkContextAppLists(repo),
		...checkUnits(repo),
		...checkDesign(repo),
	];
	assert(found.every((item) => item.rule && item.key && item.message));
	assert(new Set(found.map((item) => `${item.rule} ${item.key}`)).size === found.length,
		"Violation keys must be unique per rule");
	return found;
}

function report(found: Violation[]): number {
	const isKnown = (item: Violation): boolean => Object.hasOwn(KNOWN[item.rule] ?? {}, item.key);
	const fresh = parameters.includes("--all") ? found : found.filter((item) => !isKnown(item));
	// A fixed known violation must leave the list, so the list never overstates the gaps.
	const fixed = Object.entries(KNOWN).flatMap(([rule, keys]) => Object.keys(keys)
		.filter((key) => !found.some((item) => item.rule === rule && item.key === key))
		.map((key) => `${rule} ${key}`));
	for (const item of fresh) {
		console.error(`✗ [${item.rule}] ${item.message}`);
	}
	for (const entry of fixed) {
		console.error(`✗ [known] ${entry} no longer occurs; remove it from scripts/check-repo/known.ts.`
			.replace("; ", ".\n  "));
	}
	console.log(`${found.length - fresh.length} known, ${fresh.length} new, ${fixed.length} fixed.`);
	assert(fresh.length <= found.length);
	assert(fixed.length >= 0);
	return fresh.length + fixed.length;
}

const found = runChecks(new Repo(root));
if (parameters.includes("--json")) {
	console.log(JSON.stringify(found, null, 1));
} else {
	process.exitCode = report(found) > 0 ? 1 : 0;
}
