# @maxhill/button-sounds

A vendored copy of [button-sounds](https://github.com/joshwcomeau/button-sounds)
by Josh W. Comeau, MIT licensed (see `LICENSE`). It plays a random recorded
sample of a button click on every press and release.

Source: `package/` at upstream commit
`0bd72bd34e58ad6a7f2c1d4f2e42102b6bc62802` (button-sounds 1.0.2).

```ts
import { wireUp } from "@maxhill/button-sounds";

wireUp(document.querySelector("a")!, "hi75-soft", { volume: 0.3 });
```

Browse the sounds at <https://buttons.joshwcomeau.com>.

## Differences from upstream

- Audio is served from the app's own origin. The MP3s live in `assets/`, and
  `resolveSoundUrl` maps each sound to the file the consuming Vite build emits.
  Upstream loads them from the jsDelivr CDN. `setPath()` still overrides this.
- `setMuted(boolean)` and `isMuted()` silence every press and release, for a
  site-wide mute button.
- `@maxhill/button-sounds/page` exports `installPageSounds()`, which plays a
  sound for every button and link press on the page and wires `.sound-toggle` mute
  buttons to a setting saved in localStorage.
- Optional option fields accept `undefined`, so the source type-checks under
  `exactOptionalPropertyTypes`.
- The React bindings, the copy CLI, the WAV masters, and the unused
  `bonus-synth-cracks-trills.mp3` are left out.

To update, copy `package/src/core`, `package/src/index.ts`,
`package/src/utils.ts`, and `package/assets` from upstream and reapply the
changes above.
