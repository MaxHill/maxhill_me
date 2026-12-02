/**
 * Persistent main menu behavior: keeps the theme button label in sync,
 * and wires up the theme switcher radio forms in the popover menus.
 * Also renders auth status (sign in / sign out) into menu placeholders.
 *
 * Shares theme behavior with the site app.
 */

import { authClient } from "../auth/auth-client";
import { installThemeSwitchers } from "@maxhill/web-component-utils/theme-switcher";
import {
  getLifecycleAuthSnapshot,
  onLifecycleAuthSnapshot,
  startAuthLogin,
  startAuthLogout,
} from "../../application-lifecycle";

let authRenderVersion = 0;

function renderAuthStatus() {
  const containers = document.querySelectorAll<HTMLElement>(".auth-status");
  const renderVersion = ++authRenderVersion;
  const auth = getLifecycleAuthSnapshot();

  for (const container of containers) {
    container.replaceChildren();
    if (auth.authenticated) {
      container.classList.add("auth-account");

      const email = document.createElement("span");
      email.className = "auth-email";
      email.hidden = true;
      container.append(email);

      const signOutButton = document.createElement("button");
      signOutButton.className = "button";
      signOutButton.dataset.variant = "secondary";
      signOutButton.dataset.size = "compact";
      signOutButton.textContent = "Sign out";
      signOutButton.addEventListener("click", () => {
        startAuthLogout();
      });
      container.append(signOutButton);

      void authClient.getUserEmail().then((address) => {
        if (renderVersion !== authRenderVersion || !address) {
          return;
        }
        email.textContent = address;
        email.hidden = false;
      });
      continue;
    }

    container.classList.remove("auth-account");
    const signInButton = document.createElement("button");
    signInButton.className = "button";
    signInButton.dataset.size = "compact";
    signInButton.textContent = "Sign in";
    signInButton.addEventListener("click", () => {
      startAuthLogin();
    });
    container.append(signInButton);
  }
}

function init() {
  installThemeSwitchers();
  renderAuthStatus();
  onLifecycleAuthSnapshot(() => renderAuthStatus());
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
