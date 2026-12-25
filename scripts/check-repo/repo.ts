import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** One broken repository rule. `key` is stable, so known violations can be listed. */
export type Violation = { rule: string; key: string; message: string };

export class Repo {
	readonly root: string;
	/** Tracked files plus new files that .gitignore does not exclude. */
	readonly files: string[];

	constructor(root: string) {
		assert(existsSync(join(root, ".git")), `${root} is not a Git checkout`);
		const result = spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
			cwd: root,
			encoding: "utf8",
		});
		assert(result.status === 0, result.stderr);
		this.root = root;
		this.files = result.stdout.split("\n").filter((file) => file && existsSync(join(root, file)));
	}

	read(file: string): string {
		assert(!file.startsWith("/"), "Paths are relative to the repository root");
		const path = join(this.root, file);
		assert(existsSync(path), `Missing ${file}`);
		return readFileSync(path, "utf8");
	}

	has(file: string): boolean {
		assert(!file.startsWith("/"), "Paths are relative to the repository root");
		assert(file.length > 0, "Path must not be empty");
		return this.files.includes(file);
	}
}

export function violation(rule: string, key: string, message: string): Violation {
	assert(rule.length > 0, "Rule name is required");
	assert(key.length > 0, "Violation key is required");
	return { rule, key, message };
}
