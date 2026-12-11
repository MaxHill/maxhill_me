# Runbook — Bootstrap the sync opam switch

`mise run bootstrap:local` creates the project-local opam switch for
`apps/syncdb-server`, pins the `hegel` toolchain from GitHub, and installs the
project's dependencies. Rerun it if the switch is deleted. This runbook covers
what to do when that step fails.

## Verify

From `apps/syncdb-server/`:

```sh
mise run run     # boots the sync service against syncdb-server.dev.env
mise run test    # dune runtest
```

## Recover from a failed install

Use two build jobs during bootstrap. A fresh install with seven jobs failed
while building `stdune` (minor-GC allocation failure) and `ppxlib` (GNU ld
assertion). Retrying with two jobs succeeded without changing package versions
or the linker. The original cause is not confirmed.

If opam offers cleanup after a failed switch creation, answer `n` to keep the
installed packages. Retry the failed installation with `--jobs=2`.
If you answered `y`, the switch was deleted; run `mise run bootstrap:local` again.
`eval $(opam env)` updates the shell environment but does not create a switch.

## Delete and retry

```sh
rm -rf _opam _build
mise run bootstrap:local
```
