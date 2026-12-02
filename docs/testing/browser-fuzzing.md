# Browser fuzzing

Site and Golf use Bombadil to explore the running app with random browser actions.
The app-local dev dependency and `pnpm-lock.yaml` select the Bombadil version.

## Start a run

Use Node 22, pnpm, mise, and curl. Run `pnpm install` from the repository root.
Bombadil 0.8 supports macOS ARM64 and Linux ARM64/x86-64.
Its first run can download a browser and needs network access.

Start one app from its directory:

```sh
cd apps/site                 # or apps/golf
mise run run
```

The run task builds its workspace libraries before it starts the app.
Site uses port 4321. Golf uses port 8080.
A busy port fails the run task instead of silently selecting another port.
The run task does not watch shared libraries. Use their watch tasks when editing them.

In another terminal, enter the same app directory:

```sh
mise run fuzz --time-limit 30s
```

Without a time limit, exploration continues until you stop it.
`mise run fuzz -- --help` shows the native Bombadil options without requiring an app server.
The fuzz task never builds, starts, or stops an app server.
It checks that the target responds before it starts Bombadil.

**Use disposable data.** Bombadil can submit forms, change settings, and delete records.
Do not target production or supply credentials for an account with valuable data.
Exploration stays on the target origin unless you explicitly pass `--allow-url`.

## Worktrees and custom targets

Use the same port variable in both terminals:

```sh
# Terminal 1, in apps/site
SITE_PORT=4322 mise run run

# Terminal 2, in apps/site
SITE_PORT=4322 mise run fuzz --time-limit 30s
```

Golf uses `GOLF_PORT` instead of `SITE_PORT`.
You can set these variables in an ignored `mise.local.toml` at the worktree root:

```toml
[env]
SITE_PORT = "4322"
GOLF_PORT = "8081"
```

For an already-running preview server or a specific starting page, set `BOMBADIL_URL`:

```sh
BOMBADIL_URL=http://127.0.0.1:4322/components/ mise run fuzz --time-limit 30s
```

`BOMBADIL_TIME_LIMIT=30s mise run fuzz` also works.
An explicit `--time-limit` takes precedence over that variable.
Replay ignores the environment time limit.

## Properties and results

Each app's `bombadil.ts` exports the default actions and properties:
HTTP errors, uncaught exceptions, unhandled rejections, and console errors.
It also rejects Vite and Astro error overlays, which can appear on an HTTP 200 response.
Do not remove failing properties to make a run pass.
A short passing run does not prove that the app has no defects.

Exit codes are 0 for completion, 1 for a tool or setup error, and 2 for a property violation.
The app task and root fuzz task preserve a property-violation exit code.
Use `--exit-on-violation` to stop at the first failure.
The root fuzz task runs projects in sequence and stops on failure.
An unbounded earlier project can prevent it from reaching later projects.
Use the app-local tasks for browser exploration.

Each run prints a trace path under the app's ignored `.bombadil/run-*/` directory.
The trace includes screenshots and can contain test data. Review it before sharing.
Trace directories are unique and remain available after failures.
Delete old directories when they are no longer needed.
You can supply `--output-path PATH` instead. Its parent directory must exist.

From the app directory:

```sh
pnpm exec bombadil browser inspect .bombadil/run-XXXXXXXX/trace.bin
mise run fuzz --reproduce .bombadil/run-XXXXXXXX/trace.bin
```

Reproduce against the same app build, URL, and starting data.
Replay is best-effort and can diverge from the original run.
Use native options such as `--width 390 --height 844` for a mobile viewport.

## Check the integration

The root `mise run test` includes the CLI contract tests.
To run only those tests:

```sh
node --test scripts/fuzz-browser.test.mjs
```

These tests replace curl and Bombadil with local stubs.
They check configuration, argument forwarding, trace paths, missing servers, and exit codes.
Run a short app-local fuzz test after changing the specifications or the Bombadil version.
