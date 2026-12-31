import UniversalRouter from "universal-router";
import { html, render, type TemplateResult } from "lit-html";
import { authClient } from "./auth";
import { page } from "./parts/page";
import { tenantData } from "./db";
import { TenantControls } from "../../shared/tenant-ui";
import {
  installScopedLinks,
  scopedPath,
  takeReturnPath,
  tenantInPath,
} from "../../shared/tenant-data";

const router = new UniversalRouter<TemplateResult>([
  {
    path: "/callback",
    action: async () => {
      try {
        await authClient.handleCallback();
      } catch (error) {
        console.error("Sign-in failed", error);
      }
      const path = takeReturnPath();
      window.history.replaceState({}, "", path);
      return show();
    },
  },
  {
    path: "",
    action: () => {
      document.title = "Streaks";
      return html`<m-habits-page></m-habits-page>`;
    },
  },
  {
    path: "/habits/:key",
    action: (context) => {
      document.title = "Habit · Streaks";
      return html`<m-habit-page habit-key=${String(context["params"]["key"])}></m-habit-page>`;
    },
  },
  {
    path: "(.*)",
    action: () => {
      document.title = "Not found · Streaks";
      return page({
        title: "Page not found",
        back: { href: "/", label: "All habits" },
        content: html``,
      });
    },
  },
]);
const tenantUI = new TenantControls({
  auth: authClient,
  data: tenantData,
  issuer: import.meta.env.VITE_AUTH_URL || "http://localhost:3002",
});
let routeVersion = 0;
let previousScope = "";
installScopedLinks(document.getElementById("app")!);

/** Render a current route and account preparation, remounting data-bound pages on scope changes. */
async function show(pathname = window.location.pathname): Promise<TemplateResult> {
  const version = ++routeVersion;
  const prepared = await tenantUI.prepare(pathname);
  if (!prepared.isCurrent()) { return html``; }
  const template =
    prepared.path === null
      ? html``
      : ((await router.resolve({ pathname: prepared.path })) ?? html``);
  if (version !== routeVersion || !prepared.isCurrent()) {
    return html``;
  }
  const app = document.getElementById("app")!;
  const scope = tenantInPath(pathname) ?? "local";
  if (scope !== previousScope) {
    render(html``, app);
  }
  previousScope = scope;
  render(html`${prepared.controls}${template}`, app);
  return template;
}

// Same-origin links navigate without reloading the page.
document.addEventListener("click", (event) => {
  const link = (event.target as Element).closest?.("a");
  if (!link || link.origin !== window.location.origin || event.metaKey || event.ctrlKey) {
    return;
  }
  event.preventDefault();
  window.history.pushState({}, "", scopedPath(link.pathname));
  void show();
});

window.addEventListener("popstate", () => void show());

// Signing in or out replaces the database. Remount the page so it opens the
// new one, after every auth listener has run.
authClient.onAuthChange(() => {
  queueMicrotask(() => {
    if (window.location.pathname === "/callback") {
      return;
    }
    render(html``, document.getElementById("app")!);
    void show();
  });
});

void show();
