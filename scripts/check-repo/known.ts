// Violations that existed when each check was added, keyed by rule, with what each is.
// Fixing one makes the check fail until its entry is removed, so this list stays true.
const BADGE = "Badge and status-pattern colors were never added to @maxhill/css.";
const SCRIM = "Dialog scrim; @maxhill/css has no scrim token yet.";
const HSL = "hsl() around an oklch color-mix() is invalid, so the text color is dropped.";

export const KNOWN: Record<string, Record<string, string>> = {
	"css-undefined-property": {
		"--color-text-weak": "Muted text in admin, the app menu, the site, and m-empty-state.",
		"--h3": "Labels in golf, streaks, and the site fall back to default text styling.",
		"--shadow": "m-card, m-popover-menu, and .box render without their shadow.",
		"--color-neutral-": "Truncated token name in m-input and m-textarea.",
		"--color-status-danger-weak": BADGE,
		"--color-status-success-weak": BADGE,
		"--color-status-neutral-weak": BADGE,
		"--color-status-info-weak": BADGE,
		"--color-status-warning-weak": BADGE,
		"--color-stroke-neutral": BADGE,
		"--color-text-neutral": BADGE,
		"--color-stroke-danger": BADGE,
		"--color-text-danger": BADGE,
		"--color-stroke-success": BADGE,
		"--color-text-success": BADGE,
		"--color-stroke-info": BADGE,
		"--color-text-info": BADGE,
		"--color-stroke-warning": BADGE,
		"--color-text-warning": BADGE,
		"--inner-shadow-highlight": "Input highlight in foundation.css.",
		"--color-input-fill-focus-error": "Focused invalid input fill.",
		"--size-05": "Input spacing; the size scale has no 0.5 step.",
		"--size-0": "Margin utility; the size scale has no 0 step.",
	},
	"css-raw-color": {
		["apps/golf/src/features/bag/components/m-club-form/index.css"
			+ ":background-color:rgba(0, 0, 0, 0.6)"]: SCRIM,
		"apps/golf/src/features/bag/components/m-shot-type-list/index.css:background:rgb(0 0 0 / 55%)":
			SCRIM,
		["apps/golf/src/features/pratice-games/lag-putting/m-lag-putting-listing-page/index.css"
			+ ":background:oklch(0% 0 0 / 0.5)"]: SCRIM,
		"apps/golf/src/features/rounds/m-rounds-listing-page/index.css:background:oklch(0% 0 0 / 0.5)":
			SCRIM,
		"apps/projects/src/main.css:background:oklch(0% 0 0 / 0.5)": SCRIM,
		"apps/site/src/components/layouts/ComponentsLayout.astro:background:oklch(0 0 0 / 0.5)": SCRIM,
		"apps/streaks/src/main.css:background:oklch(0% 0 0 / 0.5)": SCRIM,
		"packages/components/src/m-command-palette/index.css:background:oklch(0 0 0 / 0.45)": SCRIM,
		"packages/components/src/m-card/index.css:color:hsl(var(--color-text))": HSL,
		"packages/components/src/m-input/index.css:color:hsl(var(--color-text))": HSL,
		"packages/components/src/m-textarea/index.css:color:hsl(var(--color-text))": HSL,
	},
	"css-motion": {
		"apps/site/src/components/RefPanel.astro:transition:background 80ms ease-out": "Row hover.",
		"apps/site/src/components/layouts/ComponentsLayout.astro:transition:background 80ms ease-out":
			"Row hover.",
		"packages/components/src/m-copy-button/index.css:transition:all 0.1s ease": "Copy feedback.",
		"packages/css/src/layouts.css:transition:left .2s ease": "Sidebar slide.",
	},
	"css-radius": {
		"apps/streaks/src/main.css:border-radius:1px": "Celebration spark particles.",
	},
};
