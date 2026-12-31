import globalCSS from "@maxhill/css?inline";
import appCSS from "./main.css?inline";
// Registers the shared components: popover menu, input, empty state, and the
// command palette. Same entry point as golf, which also keeps their sources
// out of this app's type-check.
import "@maxhill/components/register-all";
import "../../shared/app-menu";
import { installPageSounds } from "@maxhill/button-sounds/page";
import { installThemeSwitchers } from "@maxhill/web-component-utils/theme-switcher";
import { installCrt } from "@maxhill/web-component-utils/crt";
import { authClient } from "./auth";
import { MTasksPage } from "./pages/m-tasks-page";
import { MTaskPage } from "./pages/m-task-page";
import { MProjectsPage } from "./pages/m-projects-page";
import { MFragmentsPage } from "./pages/m-fragments-page";
import { MItemLinks } from "./parts/m-item-links";

const styles = [globalCSS, appCSS].map((css) => {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  return sheet;
});
document.adoptedStyleSheets = styles;

MTasksPage.define();
MTaskPage.define();
MProjectsPage.define();
MFragmentsPage.define();
MItemLinks.define();

// iOS can shrink and pan the visual viewport without resizing the page.
const updateViewport = () => {
  const viewport = visualViewport;
  const unzoomed = viewport?.scale === 1;
  document.documentElement.style.setProperty("--viewport-height",
    `${unzoomed ? viewport.height : innerHeight}px`);
  document.documentElement.style.setProperty("--keyboard-inset",
    `${unzoomed ? Math.max(0, innerHeight - viewport.height - viewport.offsetTop) : 0}px`);
};
visualViewport?.addEventListener("resize", updateViewport);
visualViewport?.addEventListener("scroll", updateViewport);
window.addEventListener("resize", updateViewport);
updateViewport();

/** Sign in or out from the menu. */
async function renderAuthStatus() {
  const signedIn = (await authClient.getToken()) !== null;
  const button = document.createElement("button");
  button.className = "button";
  button.dataset["size"] = "compact";
  button.textContent = signedIn ? "Sign out" : "Sign in to sync";
  const accountCommand = document.getElementById("command_account");
  if (accountCommand) {
    accountCommand.dataset["label"] = button.textContent;
  }
  button.addEventListener("click", () => {
    void (signedIn ? authClient.logout() : authClient.authorize());
  });
  document.querySelector(".auth-status")?.replaceChildren(button);
}

installThemeSwitchers();
installCrt();
installPageSounds("hi75-soft", { volume: 0.3, pitchVariation: 0.05 });
void renderAuthStatus();
authClient.onAuthChange(() => void renderAuthStatus());

// Production only: in dev, Vite serves modules directly and emits no worker.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/service-worker.js");
  // A new deploy installs a new worker, which takes over at once. Reload so
  // the page runs the code the new worker serves.
  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!reloading) {
      reloading = true;
      window.location.reload();
    }
  });
}

await import("./router");
