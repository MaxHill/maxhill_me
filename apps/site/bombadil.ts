import { always, extract } from "@antithesishq/bombadil";
import type { State } from "@antithesishq/bombadil/browser";

export * from "@antithesishq/bombadil/browser/defaults/properties";
export { defaultActions as actions } from "@antithesishq/bombadil/browser/defaults";

// The slowest client-side navigation in this document, in milliseconds,
// timed by the browser from astro:before-preparation until astro:page-load.
// Navigations that follow each other before a page load count from the
// first, and a navigation still loading counts as it goes. Full page loads
// are not checked: Bombadil rewrites every script for coverage as it loads,
// which adds hundreds of milliseconds users never see. Bombadil runs this
// source inside the page, so it must not use anything from this module.
const slowestNavigationMs = extract((state: State) => {
  type Tracker = { slowest: number; pendingSince: number | undefined };
  const win = state.window as Window & { __pageLoads?: Tracker };
  if (!win.__pageLoads) {
    const tracker: Tracker = { slowest: 0, pendingSince: undefined };
    win.__pageLoads = tracker;
    state.document.addEventListener("astro:before-preparation", () => {
      tracker.pendingSince ??= win.performance.now();
    });
    state.document.addEventListener("astro:page-load", () => {
      if (tracker.pendingSince === undefined) {
        return;
      }
      tracker.slowest = Math.max(tracker.slowest, win.performance.now() - tracker.pendingSince);
      tracker.pendingSince = undefined;
    });
  }
  const { slowest, pendingSince } = win.__pageLoads;
  const pending = pendingSince === undefined ? 0 : win.performance.now() - pendingSince;
  return Math.round(Math.max(slowest, pending));
});

/** Every client-side page load takes at most 300 ms. Meaningful against a production build. */
export const pagesLoadWithin300ms = always(() => slowestNavigationMs.current <= 300);
