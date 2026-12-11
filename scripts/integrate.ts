import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function run(command: string, argumentsList: string[], cwd = repoRoot): void {
  assert(command.length > 0, "Command is required");
  assert(Array.isArray(argumentsList), "Command arguments must be a list");
  console.log(`\n$ ${command} ${argumentsList.join(" ")}`);
  const result = spawnSync(command, argumentsList, {
    cwd,
    stdio: "inherit",
    env: process.env,
  });

  assert(!result.error, result.error?.message ?? "Command failed to start");
  assert(result.status === 0, `${command} exited with status ${result.status ?? "unknown"}`);
}

function git(...argumentsList: string[]): string {
  const result = spawnSync("git", argumentsList, {
    cwd: repoRoot,
    encoding: "utf8",
  });
  assert(!result.error, result.error?.message ?? "Git failed to start");
  assert(result.status === 0, result.stderr.trim() || `git ${argumentsList.join(" ")} failed`);
  return result.stdout.trim();
}

async function main(): Promise<void> {
  const branch = git("branch", "--show-current");
  assert(branch.length > 0, "Cannot integrate from a detached HEAD.");
  if (branch === "main") {
    console.error("Refusing to integrate: the current branch is already main.");
    process.exitCode = 1;
    return;
  }

  assert(git("status", "--porcelain") === "", "Commit or stash all changes before integrating.");
  assert(git("branch", "--list", "main").length > 0, "Local branch 'main' does not exist.");

  console.log(`Integrating branch '${branch}' into main.`);
  run("mise", ["run", "test"]);
  // One fuzzer at a time: the browser fuzzers check page timing, which other
  // fuzzers would skew by competing for the CPU.
  run("mise", ["run", "--jobs", "1", "fuzz"]);

  run("git", ["checkout", "main"]);
  run("git", ["merge", "--no-edit", branch]);
  console.log(`Merged '${branch}' into main.`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
