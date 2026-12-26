# Projects

A task-first app using Vite, TypeScript, lit-html page web components,
the shared maxhill.me design system, and direct SyncDB access in pages.
Tasks have a required title, optional description, and todo/done status.
Text edits save after a short pause or on blur; status changes save immediately.
New tasks always start as Todo. Existing task editors retain the shared Status combobox.
Completing a task plays Streaks' rising four-note reward, respecting the sound mute setting.
Projects have a title and description and organize tasks. All tasks includes
both project-associated and unassigned tasks; project views show only their tasks.
The Project picker uses No project for optional assignment. Existing tasks
need no migration. Project
metadata stays separate from content so future content types can be added
without changing project records. Only tasks are implemented now.

## Run and test

After the repository's local bootstrap, run `mise run run` here. Projects
uses port 8083, the local auth issuer on 3002, and `/v4/sync` on 3001.
`mise run test` runs lint, both TypeScript checks, and Chromium task-flow
and actual audio-output tests against Vite with real IndexedDB and Web Audio.
The repository bootstrap installs Playwright's headless Chromium.

Guests keep work in a separate local database. Signed-in users choose an
explicit `/t/<tenantId>` workspace using the shared menu. Authenticated
local caches are isolated by account, tenant, and the `projects` database
name. The menu can copy local tasks into a workspace without deleting the
original local work. The production service worker caches the app shell,
fonts, and assets so task routes and editing work offline.

## Production setup

`vps/projects/projects.caddy` serves `projects.maxhill.me`, with SPA route
fallback and uncached PWA entry files. Bootstrap installs this site and
creates `/opt/projects`; `mise run deploy:projects` builds with the public
auth and sync URLs and swaps the release symlink like Streaks.

Before the first release:

- Confirm `projects.maxhill.me` routes to the same VPS as the sibling apps.
- Add `projects-app` to `AUTH_AUDIENCE` in the encrypted sync-server config,
  retaining every existing audience. Follow `docs/runbooks/edit-secrets.md`.
- Bootstrap the VPS and deploy sync, Projects, and the main site.

These steps change production and require approval. The encrypted config
requires an existing SOPS recipient key. No plaintext secret belongs here.
