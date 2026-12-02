import { defaultActions } from "@antithesishq/bombadil/browser/defaults";

export * from "@antithesishq/bombadil/browser/defaults/properties";

// Skip sign-in until development login is available.
export const actions = defaultActions.filter((action) =>
  typeof action !== "object" ||
  !("Click" in action) ||
  (action.Click.fingerprint.accessibleName !== "Sign in" &&
    action.Click.fingerprint.textContent !== "Sign in")
);
