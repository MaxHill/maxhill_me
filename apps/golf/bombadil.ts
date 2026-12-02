import { always } from "@antithesishq/bombadil";
import { extract } from "@antithesishq/bombadil/browser";

export * from "@antithesishq/bombadil/browser/defaults";

// Dev servers can return HTTP 200 while an error overlay hides the broken app.
const errorOverlay = extract(({ document }) =>
  document.querySelector("vite-error-overlay") !== null
);
export const noDevServerErrorOverlay = always(() => !errorOverlay.current);
