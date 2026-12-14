import globalCSS from "@maxhill/css?inline";
import appCSS from "./main.css?inline";
// Registers the shared components: popover menu, empty state, and the
// command palette. Same entry point as golf and streaks.
import "@maxhill/components/register-all";
import { installPageSounds } from "@maxhill/button-sounds/page";
import { installThemeSwitchers } from "@maxhill/web-component-utils/theme-switcher";
import { html, render } from "lit-html";
import { authClient } from "./auth";
import { MDashboardPage } from "./pages/m-dashboard-page";

document.adoptedStyleSheets = [globalCSS, appCSS].map((css) => {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  return sheet;
});

MDashboardPage.define();

/** Sign in or out from the menu. */
async function renderAuthStatus() {
  const signedIn = (await authClient.getToken()) !== null;
  const button = document.createElement("button");
  button.className = "button";
  button.dataset["size"] = "compact";
  button.textContent = signedIn ? "Sign out" : "Sign in";
  button.addEventListener("click", () => {
    void (signedIn ? authClient.logout() : authClient.authorize());
  });
  const accountCommand = document.getElementById("command_account");
  if (accountCommand) {
    accountCommand.dataset["label"] = button.textContent;
  }
  document.querySelector(".auth-status")?.replaceChildren(button);
}

/** The one page. Signing in or out remounts it so it loads with the new account. */
function showDashboard() {
  const app = document.getElementById("app")!;
  render(html``, app);
  render(html`<m-dashboard-page></m-dashboard-page>`, app);
}

installThemeSwitchers();
installPageSounds("hi75-soft", { volume: 0.3, pitchVariation: 0.05 });
void renderAuthStatus();
authClient.onAuthChange(() => {
  void renderAuthStatus();
  showDashboard();
});

if (window.location.pathname === "/callback") {
  try {
    await authClient.handleCallback();
  } catch (error) {
    console.error("Sign-in failed", error);
  }
  window.history.replaceState({}, "", "/");
}
showDashboard();
