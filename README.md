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

Install [Mise](https://mise.jdx.dev) and Homebrew, trust the repository, and bootstrap it:

```sh
mise trust
mise run bootstrap:local
```

`bootstrap:local` installs the Mise tools, workspace dependencies, Playwright's Chromium, and the sync server's opam switch, then builds the shared packages. Every other task works after it. It is safe to rerun; if the opam step fails, see [`docs/runbooks/bootstrap-sync.md`](docs/runbooks/bootstrap-sync.md).

## Common workflows

Run a project from its directory with its standard Mise tasks:

```sh
cd apps/site
mise run run       # local development server
mise run test      # bounded checks
mise run fuzz      # explore production builds with Bombadil (golf needs local auth and sync)
mise run deploy    # deploy; some package deploy tasks only build artifacts
```

At the repository root:

```sh
mise run run        # start configured workspace projects together
mise run test       # build shared artifacts and run project checks
mise run fuzz       # run project fuzz tasks
mise run integrate  # test and fuzz this clean branch, then merge it into local main
```

`mise run integrate` requires a named branch, a local `main`, and a clean worktree. It runs tests and fuzz tasks before checking out `main` and merging the branch. It does not push or deploy.

Deploy an app to the VPS with `mise run deploy:<app>` (for example `deploy:site` or `deploy:sync`). Deployments require the configured host, credentials, and relevant secrets. See [`docs/vps.md`](docs/vps.md).

## Packages and apps

Project-specific setup and usage notes live in the relevant app or package README where needed. Each maintained project defines its tasks in `mise.toml`; examples and component documentation live alongside their source.
