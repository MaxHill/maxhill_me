import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const runner = fileURLToPath(new URL("./fuzz-browser.sh", import.meta.url));

// Exercise the real shell entry point, but never start a browser or touch an app server.
function fixture(context) {
  const directory = mkdtempSync(join(tmpdir(), "bombadil-integration-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const environment = { ...process.env };
  for (const key of ["SITE_PORT", "GOLF_PORT", "BOMBADIL_URL", "BOMBADIL_TIME_LIMIT"]) {
    delete environment[key];
  }
  Object.assign(environment, {
    PATH: `${directory}:${process.env.PATH}`,
    CURL_ARGS: join(directory, "curl-args"),
    BROWSER_ARGS: join(directory, "browser-args"),
  });
  writeFileSync(join(directory, "curl"), '#!/bin/sh\n' +
    'printf "%s\\n" "$@" > "$CURL_ARGS"\nexit "${CURL_STATUS:-0}"\n', { mode: 0o700 });
  writeFileSync(join(directory, "pnpm"), '#!/bin/sh\n' +
    'printf "%s\\n" "$@" > "$BROWSER_ARGS"\n' +
    'if [ "${BROWSER_SIGNAL:-}" = TERM ]; then kill -TERM $$; fi\n' +
    'exit "${BROWSER_STATUS:-0}"\n', { mode: 0o700 });
  assert(existsSync(join(directory, "curl")));
  assert(existsSync(join(directory, "pnpm")));
  return { directory, environment };
}

function run(setup, app = "site", arguments_ = [], environment = {}) {
  return spawnSync("sh", [runner, app, ...arguments_], {
    cwd: setup.directory,
    env: { ...setup.environment, ...environment },
    encoding: "utf8",
    timeout: 5000,
  });
}

function browserArguments(setup) {
  return readFileSync(setup.environment.BROWSER_ARGS, "utf8").trimEnd().split("\n");
}

const apps = [["site", "4321", "SITE_PORT"], ["golf", "8080", "GOLF_PORT"]];
for (const [app, port, variable] of apps) {
  await test(`${app}: defaults to the run task port, headless and unbounded`, (context) => {
    const setup = fixture(context);
    const result = run(setup, app);
    assert.equal(result.status, 0, result.stderr);
    const arguments_ = browserArguments(setup);
    assert.deepEqual(arguments_.slice(0, 6),
      ["exec", "bombadil", "browser", "test", "--headless", `http://127.0.0.1:${port}/`]);
    assert(arguments_.includes("./bombadil.ts"));
    assert(!arguments_.includes("--time-limit"));
    assert(!arguments_.includes("--allow-url"));
    assert(!arguments_.includes("--no-sandbox"));
    assert.match(result.stdout, /Bombadil trace:/u);
    const curlArguments = readFileSync(setup.environment.CURL_ARGS, "utf8");
    assert.match(curlArguments, /--max-time\n10/u);
    assert.match(curlArguments, /--noproxy\n\*/u);
  });

  await test(`${app}: custom port is respected`, (context) => {
    const setup = fixture(context);
    const result = run(setup, app, [], { [variable]: "19873" });
    assert.equal(result.status, 0, result.stderr);
    assert(browserArguments(setup).includes("http://127.0.0.1:19873/"));
  });
}

await test("native options survive without shell evaluation", (context) => {
  const setup = fixture(context);
  const header = "X-Test=hello world; touch unexpected";
  const result = run(setup, "site", ["--header", header, "--exit-on-violation"], {
    BOMBADIL_URL: "http://127.0.0.1:12345/components/",
    BOMBADIL_TIME_LIMIT: "8s",
  });
  assert.equal(result.status, 0, result.stderr);
  const arguments_ = browserArguments(setup);
  assert(arguments_.includes("http://127.0.0.1:12345/components/"));
  assert.equal(arguments_[arguments_.indexOf("--time-limit") + 1], "8s");
  assert.equal(arguments_[arguments_.indexOf("--header") + 1], header);
  assert(arguments_.includes("--exit-on-violation"));
  assert(!existsSync(join(setup.directory, "unexpected")));
});

for (const limit of [["--time-limit", "2s"], ["--time-limit=2s"]]) {
  await test(`native ${limit[0]} overrides the environment time limit`, (context) => {
    const setup = fixture(context);
    const result = run(setup, "site", limit, { BOMBADIL_TIME_LIMIT: "8s" });
    assert.equal(result.status, 0, result.stderr);
    assert(!browserArguments(setup).includes("8s"));
    assert.deepEqual(browserArguments(setup).slice(-limit.length), limit);
  });
}

for (const output of [["--output-path", "my trace.bin"], ["--output-path=my trace.bin"]]) {
  await test(`explicit ${output[0]} suppresses the automatic trace path`, (context) => {
    const setup = fixture(context);
    const result = run(setup, "golf", output);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(browserArguments(setup).slice(-output.length), output);
    assert(!existsSync(join(setup.directory, ".bombadil")));
  });
}

await test("each run gets its own trace directory", (context) => {
  const setup = fixture(context);
  assert.equal(run(setup).status, 0);
  const first = browserArguments(setup).at(-1);
  assert.equal(run(setup).status, 0);
  const second = browserArguments(setup).at(-1);
  assert.notEqual(first, second);
  assert(existsSync(join(setup.directory, first, "..")));
  assert(existsSync(join(setup.directory, second, "..")));
});

for (const replay of [["--reproduce", "previous trace.bin"], ["--reproduce=previous trace.bin"]]) {
  await test(`replay (${replay[0]}) does not inherit a conflicting time limit`, (context) => {
    const setup = fixture(context);
    const result = run(setup, "site", replay, { BOMBADIL_TIME_LIMIT: "8s" });
    assert.equal(result.status, 0, result.stderr);
    assert(!browserArguments(setup).includes("--time-limit"));
    assert.deepEqual(browserArguments(setup).slice(-replay.length), replay);
  });
}

await test("unavailable server fails before launching Bombadil", (context) => {
  const setup = fixture(context);
  const result = run(setup, "golf", [], { CURL_STATUS: "7" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Start `mise run run` in apps\/golf first/u);
  assert(!existsSync(setup.environment.BROWSER_ARGS));
  assert(!existsSync(join(setup.directory, ".bombadil")));
});

await test("help requires neither a server nor an artifact directory", (context) => {
  const setup = fixture(context);
  const result = run(setup, "site", ["--help"], { CURL_STATUS: "7" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(browserArguments(setup), ["exec", "bombadil", "browser", "test", "--help"]);
  assert(!existsSync(setup.environment.CURL_ARGS));
  assert(!existsSync(join(setup.directory, ".bombadil")));
});

await test("unknown apps are rejected without network access", (context) => {
  const setup = fixture(context);
  const result = run(setup, "unknown");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unknown browser fuzz app/u);
  assert(!existsSync(setup.environment.CURL_ARGS));
});

for (const status of [0, 1, 2]) {
  await test(`native Bombadil exit code ${status} is preserved`, (context) => {
    const setup = fixture(context);
    const result = run(setup, "site", [], { BROWSER_STATUS: String(status) });
    assert.equal(result.status, status);
    assert(existsSync(setup.environment.BROWSER_ARGS));
  });
}

await test("termination is not converted into success", (context) => {
  const setup = fixture(context);
  const result = run(setup, "site", [], { BROWSER_SIGNAL: "TERM" });
  assert.equal(result.signal, "SIGTERM");
  assert.equal(result.status, null);
});

await test("Astro enforces its port through Vite configuration", async () => {
  // Astro 5 ignores an unknown --strictPort CLI flag instead of forwarding it to Vite.
  const { default: configuration } = await import("../apps/site/astro.config.mjs");
  assert.equal(configuration.vite.server.strictPort, true);
});

await test("root fuzz preserves exit code 2 and stops before the next app", (context) => {
  const setup = fixture(context);
  const source = readFileSync(new URL("../mise.toml", import.meta.url), "utf8");
  const task = source.match(/\[tasks\.fuzz\][\s\S]*?run = """\n([\s\S]*?)"""/u)?.[1];
  assert(task, "Root fuzz task is present");
  assert.match(task, /exit \$\?/u);
  // Reuse the runner fixture as a tiny workspace, with two eligible app task files.
  const script = 'mkdir -p apps/first apps/second;\n' +
    'touch apps/first/mise.toml apps/second/mise.toml;\n';
  writeFileSync(join(setup.directory, "mise"), '#!/bin/sh\nexit 2\n', { mode: 0o700 });
  const result = spawnSync("sh", ["-c", script + task], {
    cwd: setup.directory, env: setup.environment, encoding: "utf8", timeout: 5000,
  });
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stdout, /apps\/first/u);
  assert.doesNotMatch(result.stdout, /apps\/second/u);
});
