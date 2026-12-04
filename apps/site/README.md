# Site

Astro static site for maxhill.me. Pages and reusable UI are under `src/`; documentation pages are in the Astro content collection at `src/content/documentation/`.

From this directory:

```sh
mise run run      # Astro dev server
mise run test     # Oxlint and Astro checks
mise run fuzz     # Bombadil browser test against the running site
mise run deploy   # build and deploy to the VPS
```

The site deploys through `vps/site/deploy.ts`. VPS setup, credentials, and deployment behavior are documented in [`../../docs/vps.md`](../../docs/vps.md).
