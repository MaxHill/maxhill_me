import { always, extract } from "@antithesishq/bombadil";

export * from "@antithesishq/bombadil/browser/defaults/properties";
export { defaultActions as actions } from "@antithesishq/bombadil/browser/defaults";

// The slowest in-app navigation in this document, in milliseconds, timed by
// the browser from the navigation until the routed page has rendered (its
// shadow root has content). Navigations that follow each other before a
// render count from the first, and a navigation still loading counts as it
// goes. Full page loads are not checked: Bombadil rewrites every script for
// coverage as it loads, which adds hundreds of milliseconds users never see.
// Bombadil runs this source inside the page, so it must not use anything from
// this module.
const slowestNavigationMs = extract((state) => {
  type Tracker = { slowest: number; pendingSince: number | undefined };
  const win = state.window as Window & {
    __pageLoads?: Tracker;
    navigation?: EventTarget;
  };
  if (!win.__pageLoads) {
    const tracker: Tracker = { slowest: 0, pendingSince: undefined };
    win.__pageLoads = tracker;
    const rendered = () => {
      const page = state.document.querySelector("#app")?.firstElementChild;
      return page != null && (!page.shadowRoot || page.shadowRoot.childElementCount > 0);
    };
    const check = () => {
      const since = tracker.pendingSince;
      if (since === undefined) {
        return;
      }
      if (!rendered()) {
        win.requestAnimationFrame(check);
        return;
      }
      // Count the frame that paints the page.
      win.requestAnimationFrame(() => {
        tracker.slowest = Math.max(tracker.slowest, win.performance.now() - since);
        tracker.pendingSince = undefined;
      });
    };
    win.navigation?.addEventListener("navigate", (event) => {
      // Only in-app navigations. Loading another document (sign-in, reload)
      // is not the router's work, and the pending page leaves with it.
      const sameDocument = (event as Event & { destination?: { sameDocument?: boolean } })
        .destination?.sameDocument;
      if (!sameDocument) {
        tracker.pendingSince = undefined;
        return;
      }
      if (tracker.pendingSince !== undefined) {
        return;
      }
      tracker.pendingSince = win.performance.now();
      // The router renders asynchronously after the navigation starts.
      win.requestAnimationFrame(check);
    });
  }
  const { slowest, pendingSince } = win.__pageLoads;
  const pending = pendingSince === undefined ? 0 : win.performance.now() - pendingSince;
  return Math.round(Math.max(slowest, pending));
});

/** Every in-app page loads within 300 ms. Meaningful against a production build. */
export const pagesLoadWithin300ms = always(() => slowestNavigationMs.current <= 300);
