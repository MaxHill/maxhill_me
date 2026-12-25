# Agent guidance

`CONTEXT.md` defines this repo's domain terms. Use them, and avoid the
terms it lists under _Avoid_, in code, docs, and messages.

`DESIGN.md` describes the shared look and feel; consult it for UI work
that has no existing component or page to follow.

Run `mise run test:root` after any change, plus `mise run test` in each
project you touched. `test:root` enforces the repo's conventions for
projects, `vps/` wiring, and CSS tokens; each error says how to fix it.
On a fresh clone, run `mise trust` and `mise run bootstrap:local` first.

Durable plans and proposals belong in GitHub Discussions and actionable
work in GitHub Issues. Never commit `PLAN.md`; it is local scratch.
