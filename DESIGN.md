# Design

maxhill.me looks and feels like 80s computer hardware: warm cream plastic,
a monospace screen, and keys that click. The style is cassette futurism,
built on a strict token system and the modern web platform.

This file describes the look the apps share today and the direction new
work should take. `mise run test:root` enforces its token, corner, color,
and motion rules for CSS. The site (`apps/site`), golf (`apps/golf`), streaks
(`apps/streaks`), admin (`apps/admin`), and the sign-in pages
(`apps/auth`) all use it, through `@maxhill/css` and
`@maxhill/components`.

## Principles

1. **It feels like hardware.** Every press gets an answer: a click sound,
   a visible pressed state, and on phones a haptic tick. Controls behave
   like keys and switches, and settings such as theme, mute, and CRT stay
   where you left them.
2. **The screen is a terminal.** Text is monospace, headings use a pixel
   display font, and copy can borrow command-line phrasing, such as
   `$ streaks --list` in an empty state.
3. **Warm, not neon.** The base is cream plastic and rust orange. Synthwave
   (neon glow, VHS glitch, lasers, grid horizons) is an accent for rare
   moments, such as the CRT effect or a reward, never the base look.
4. **Tokens, not one-off values.** Colors, spacing, type, borders, and
   focus rings come from `@maxhill/css` tokens. A new value goes into the
   system first.
5. **Fast and offline.** Apps are static, load quickly, and work offline
   as PWAs. Weight is a design cost: import only the components a page uses.
6. **Quiet confidence.** No marketing copy, no decoration for its own
   sake. The craft carries it.

## Color

Colors are built in OKLCH with `color-mix()` from a few seeds. Each seed
expands to a 50–950 scale, and semantic tokens such as
`--color-primary-fill-loud`, `--color-text-softer`, and `--color-stroke`
map onto it. Components use the semantic tokens, never the scales.

| Role | Seed | How it reads |
| --- | --- | --- |
| Primary | `#f97316` orange | Filled buttons use the 800 step, a burnt rust |
| Light background | `#db9640` amber, mixed with white | Cream, like old computer plastic |
| Dark background | `#08090a` | Near-black screen, a hint of blue |
| Neutral | `#8b8c93` | Borders, softer text |
| Constructive | `#5ab983` green | Done, met, success |
| Destructive | `#ef5655` red | Delete, errors |

Both themes get equal care. The theme follows the system setting unless
the visitor picks Light or Dark in the menu, and the choice persists.

## Type

Two families, four sizes:

| Token | Use |
| --- | --- |
| `--h1` | 2rem bold Departure Mono: page titles |
| `--h2` | 1.5rem medium IBM Plex Mono: section headings |
| `--p` | 1rem IBM Plex Mono: body text |
| `--p2` | 0.875rem IBM Plex Mono: captions, metadata |

Hierarchy comes from weight, color, and the display font, not from more
sizes. Small labels, such as menu section titles and back links, use
uppercase Departure Mono with wide letter spacing.

## Shape and space

- **Square corners.** `--radius-box` and `--radius-input` are 0. App icons
  are the one exception: the operating system expects a rounded square.
- **Lines between things, not boxes around them.** Lists are rows split by
  hairlines (`--border`), set inside the page margin, with no card around
  each item. Use a box only for something that floats, such as a dialog,
  popover, or toast, or for a key you press.
- **Hairline borders.** Use `--border` (1px, `--color-stroke`) to separate
  things, not shadows or fills.
- **No soft shadows, no gradients** on controls and surfaces. Gradients are
  fine inside background patterns and the CRT effect.
- **Spacing** comes from the `--size-*` scale (fixed, fluid, and
  character-based content widths). Pages inset by `--body-margin`, and the
  fixed top menu is `--menu-height`.
- **Layout primitives** (stack, grid, collection, content grid) take
  `data-*` attributes such as `data-gap` and `data-padding`.
- **Focus** always shows `--outline`, the primary-colored ring.

## Texture

- **Background patterns:** `.background-pattern` with `data-pattern` set
  to lines, dots, diagonal, or grid.
- **Dithered art:** heroes draw an animated ordered-dither halftone on a
  canvas with `startDither` from `@maxhill/web-component-utils/dither`;
  each page supplies its own shape, as on the site's home, golf's
  landing page, streaks' data bars, and the sign-in signature. Small panel
  drawings are CSS gradients or inline SVG in `currentColor`, so they
  invert with the panel. `scripts/dither-svg`
  turns an image into a dithered SVG for other illustrations.
- **CRT effect:** an optional overlay with scanlines, chromatic aberration,
  and a vignette, set with a slider (`installCrt` in
  `@maxhill/web-component-utils`). It costs nothing at 0.

## Sound and touch

- **Key clicks:** every button, link, radio, and checkbox plays a recorded
  mechanical key sample (`hi75-soft`, volume 0.3, pitch ±5%) from
  `@maxhill/button-sounds`, Josh W. Comeau's button-sounds. A speaker
  button in the menu mutes it, and the setting persists.
- **Rewards:** streaks generates short tones in the browser for progress.
  The note climbs with each registration in a week, and meeting the weekly
  goal plays a rising chime. Generated tones respect the mute setting.
- **Haptics:** a short vibration confirms a registration on phones that
  support it. iOS does not.
- Sound and haptics confirm what happened; they never carry meaning that
  the screen does not show.

## Motion

Motion is quick and physical, like a key that springs back.

- Animate `transform` and `opacity` only.
- Keep press feedback short: about 300 ms or less. A small springy pop,
  like streaks' day buttons, is welcome on a successful press.
- A reward moment may be bigger and last a little longer, such as streaks'
  burst of pixel-square sparks when a weekly goal is met.
- Honor `prefers-reduced-motion`: skip the movement, keep sound and haptics.

## Interaction patterns

- **Readouts for numbers:** a row of large display-font numbers, each over
  a small uppercase label, split by vertical hairlines, like the counters
  on a hardware panel. Admin's overview and streaks' habit page use one.
- **One filled button per screen** for the main action. Other actions are
  quiet text or icon buttons, and destructive ones are quiet text in the
  destructive color.
- **Keys stay keys.** Buttons that are the main thing you press, such as
  streaks' days or golf's score and result keys, keep their key look.
- **Pick from a list in a popover:** a quiet text button opens an
  `m-listbox` in an `m-popover-menu`, and picking saves at once, as in
  admin's role and member pickers. Inside a menu that is already open,
  such as the theme picker, the listbox sits in the menu directly; each
  theme row shows a swatch of the screen it gives you.
- **Top menu:** `maxhill.me /<app>` on the left; the command palette,
  mute, and menu buttons on the right. The menu holds account, theme, and
  CRT settings.
- **Command palette:** every app has one on Cmd/Ctrl+K. Each page adds its
  own actions to it, so anything a page can do is reachable by keyboard.
- **Auto-save edits.** Changes save as you make them, with no Save
  button, the way a switch stays where you flip it. Save text fields when
  they lose focus or after a short pause in typing.
- **Undo over confirm** for small actions, such as streaks' Undo toast.
  Confirm only destructive actions, such as deleting a habit.
- **Empty states** use `m-empty-state` with a command-line title.

## App icons

Each app's icon is a cream (`#fbf3e9`) rounded square with the app's name
in black Departure Mono, and its favicon is the first letter in the same
style. The manifest's background and theme colors are the same cream.
Golf's `public/icon.svg` and `favicon.svg` are the templates.

## Known gaps

Places where the code does not match this file yet. CSS gaps, such as
tokens that are used but never defined, are listed with reasons in
`scripts/check-repo/known.ts`. Other gaps:

- **Some edit forms have a Save button** instead of saving as you edit:
  golf's club form and golf's lag putting game form.
- **Streaks has no CRT slider** in its menu; the site and golf do.
- **Golf and streaks load every shared component** through `register-all`,
  about 80 KB gzipped, because importing single components fails their
  type-checks.
