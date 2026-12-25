# Runbook — Add an app

Change a small set of files.
Run two commands.
This runbook stays manual on purpose; `mise run test:root`
checks that the files agree.

Pick a pattern:

- **Service app** — a long-running binary with a port. Templates:
  `syncdb-server`, `auth`.
- **Static app** — a built directory of HTML, JS, and CSS. Templates:
  `site`, `golf`.

---

## 1. Product code

Create `apps/<name>/` with the files the app's own tooling needs
(`package.json`, `dune-project`, and so on). Nothing under `apps/<name>/`
refers to the VPS.

## 2. `vps/<name>/`

Copy the nearest sibling directory.
Rename the files.
Edit the file content.

### Service app

Create five files:

- **`<name>.service`** — the systemd unit.
  Copy `vps/syncdb-server/syncdb-server.service`.
  Replace `syncdb-server` with `<name>`.
  Keep `OnFailure=alert-on-failure@%n.service`.
- **`<name>.caddy`** — the reverse-proxy block. Pick a localhost port that
  nothing else on the box uses.
  ```
  <name>.maxhill.me {
      reverse_proxy localhost:<port>
  }
  ```
- **`<name>.prod.enc.env`** — the sops-encrypted dotenv file. Create it
  with:
  ```bash
  sops edit vps/<name>/<name>.prod.enc.env
  ```
  SOPS opens `$EDITOR` with an empty dotenv skeleton.
  SOPS encrypts the file on save with recipients in `.sops.yaml`.
  Add `KEY=value` lines for each value the app reads.
  Use `process.env` or `Sys.getenv` names.
  Plaintext does not go to disk.
- **`deploy.ts`** — copy `vps/syncdb-server/deploy.ts`.
  Run `s/syncdb-server/<name>/g` where needed.
  Change the build command and artifact path.
- **`deploy-remote.ts`** — copy
  `vps/syncdb-server/deploy-remote.ts`.
  Update release steps.
  Update the symlink swap path.
  Update env decrypt paths.
  Update service restart and checks.

### Static app

Create three files:

- **`<name>.caddy`** — a `file_server` from `/opt/<name>/current`:
  ```
  <name>.maxhill.me {
      root * /opt/<name>/current
      file_server
      encode zstd gzip
  }
  ```
- **`deploy.ts`** — copy `vps/site/deploy.ts`.
  Run `s/site/<name>/g`.
  Change the build command and dist path.
- **`deploy-remote.ts`** — copy `vps/site/deploy-remote.ts`.
  Keep the release symlink swap.
  Adjust paths for `<name>`.

## 3. Wire it into bootstrap and the deploy tasks

Run:

```bash
mise run test:root
```

It lists each missing piece with the line to add: the `install` lines and
the `apps` entry in `vps/bootstrap-remote.ts`, the `systemctl enable` entry
and the `vps/sudoers.deploy` restart grant for a service app, the `deploy`
task in `apps/<name>/mise.toml`, and the `deploy:<name>` task in the root
`mise.toml` and its place in the root `deploy` task. Repeat until it passes.

Also add `<name>` to the matching "Today:" lists in `CONTEXT.md`; the same
check compares them with `vps/`.

## 4. DNS

Point `<name>.maxhill.me` (or the hostname in `<name>.caddy`) at the VPS
IP.

## 5. Run it

```bash
mise run bootstrap        # installs the new unit and caddy site, chowns dirs
mise run deploy:<name>    # first release
```

For a service app, the first deploy starts the service.
Bootstrap installs the unit first.
No binary exists before the first deploy.
`systemctl start <name>` fails before the first deploy.

## Verify

```bash
ssh deploy@$VPS_HOST systemctl is-active <name>.service   # service apps
curl -I https://<name>.maxhill.me                         # both
```
