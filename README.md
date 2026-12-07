# maxhill.me

Personal-site monorepo and tooling for the apps, packages, and VPS that run maxhill.me.

## Repository layout

- `apps/` — deployable apps (Astro site, Golf PWA, auth service, and sync server) plus the Zig compaction experiment.
- `packages/` — shared web components, CSS, sync client, and development utilities.
- `vps/` — bootstrap, per-app deploy scripts, systemd/Caddy configuration, and encrypted production settings.
- `docs/adr/` — accepted architectural decisions; `docs/runbooks/` — operational procedures.
- `scripts/integrate.ts` — local test/fuzz-and-merge workflow.

The repository vocabulary and deploy model are defined in [`CONTEXT.md`](CONTEXT.md). VPS operations are described in [`docs/vps.md`](docs/vps.md).

## Prerequisites

Install the versions configured by Mise and the pinned pnpm version from the root `package.json`. Native projects may need the tools listed in their local `mise.toml` files. Then install workspace dependencies:

```sh
pnpm install
mise run setup   # one-time Playwright Chromium setup for browser tests
```

Some workflows also require project-specific setup. For the OCaml sync server, follow [`docs/runbooks/bootstrap-sync.md`](docs/runbooks/bootstrap-sync.md).

## Common workflows

Run a project from its directory with its standard Mise tasks:

```sh
cd apps/site
mise run run       # local development server
mise run test      # bounded checks
mise run fuzz      # browser exploration (requires the app to be running)
mise run deploy    # deploy; some package deploy tasks only build artifacts
```

At the repository root:

```sh
mise run run        # start configured workspace projects together
mise run test       # build shared artifacts and run project checks
mise run fuzz       # run project fuzz tasks
mise run generate   # run Plop generators
mise run integrate  # test and fuzz this clean branch, then merge it into local main
```

`mise run integrate` requires a named branch, a local `main`, and a clean worktree. It runs tests and fuzz tasks before checking out `main` and merging the branch. It does not push or deploy.

Deploy an app to the VPS with `mise run deploy:<app>` (for example `deploy:site` or `deploy:sync`). Deployments require the configured host, credentials, and relevant secrets. See [`docs/vps.md`](docs/vps.md).

### Authenticated Golf fuzzing

Run these in separate terminals from the repo root. Start the dev issuer
before sync so sync can fetch its signing keys. The
[sync switch setup](docs/runbooks/bootstrap-sync.md) is required for the sync task.

```sh
mise run //apps/auth:run:dev-login       # localhost:3003
mise run //apps/syncdb-server:run:fuzz   # localhost:3004
mise run //apps/golf:run:fuzz            # localhost:8081
mise run //apps/golf:fuzz:auth           # Bombadil can click Sign in
```

The fuzz stack uses a synthetic account and in-memory auth and sync
storage. Restart sync if you restart the issuer. The normal `run` tasks
and unauthenticated `fuzz` task still work as before.

## Packages and apps

Project-specific setup and usage notes live in the relevant app or package README where needed. Each maintained project defines its tasks in `mise.toml`; examples and component documentation live alongside their source.
