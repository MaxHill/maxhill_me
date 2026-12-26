import UniversalRouter from "universal-router";
import { html, render, type TemplateResult } from "lit-html";
import { authClient } from "./auth";
import { page } from "./parts/page";
import { tenantData } from "./db";
import { TenantControls } from "../../shared/tenant-ui";
import { MTaskAdd } from "./parts/m-task-add";
import { MWorkspaceNav } from "./parts/m-workspace-nav";
import {
  installScopedLinks,
  scopedPath,
  takeReturnPath,
  tenantInPath,
} from "../../shared/tenant-data";

const router = new UniversalRouter<TemplateResult>([
  { path: "/fragments", action: () => {
    document.title = "Fragments · Projects";
    return html`<m-fragments-page></m-fragments-page>`;
  } },
  { path: "/projects", action: () => {
    document.title = "All projects · Projects";
    return html`<m-projects-page></m-projects-page>`;
  } },
  { path: "/projects/:key", action: (context) => {
    document.title = "Project · Projects";
    return html`<m-projects-page
      project-key=${String(context["params"]["key"])}></m-projects-page>`;
  } },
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
      document.title = "All tasks · Projects";
      return html`<m-tasks-page></m-tasks-page>`;
    },
  },
  {
    path: "/tasks/:key",
    action: (context) => {
      document.title = "Task · Projects";
      return html`<m-task-page task-key=${String(context["params"]["key"])}></m-task-page>`;
    },
  },
  {
    path: "(.*)",
    action: () => {
      document.title = "Not found · Projects";
      return page({
        title: "Page not found",
        back: { href: "/", label: "All tasks" },
        content: html``,
      });
    },
  },
]);
MTaskAdd.define();
MWorkspaceNav.define();
const tenantUI = new TenantControls({
  auth: authClient,
  data: tenantData,
  issuer: import.meta.env.VITE_AUTH_URL || "http://localhost:3002",
});
let routeVersion = 0;
let previousScope = "";
let previousPath = "";
installScopedLinks(document.getElementById("app")!);

async function show(pathname = window.location.pathname,
  scrollToTop = true): Promise<TemplateResult> {
  const version = ++routeVersion;
  const prepared = await tenantUI.prepare(pathname);
  const template =
    prepared.path === null
      ? html``
      : ((await router.resolve({ pathname: prepared.path })) ?? html``);
  if (version !== routeVersion) {
    return html``;
  }
  const app = document.getElementById("app")!;
  const scope = tenantInPath(pathname) ?? "local";
  if (scope !== previousScope) {
    render(html``, app);
  }
  previousScope = scope;
  const projectKey = prepared.path?.match(/^\/projects\/([^/]+)$/)?.[1] ?? "";
  render(html`${prepared.controls}${prepared.path === null ? html``
    : html`<m-workspace-nav path=${prepared.path}></m-workspace-nav>`}
    ${template}${prepared.path === null ? html``
    : html`<m-task-add project-key=${projectKey}></m-task-add>`}`, app);
  if (previousPath && previousPath !== pathname) {
    if (scrollToTop) { window.scrollTo(0, 0); }
    requestAnimationFrame(() => {
      if (version === routeVersion) {
        app.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
      }
    });
  }
  previousPath = pathname;
  return template;
}

// Same-origin links navigate without reloading the page.
document.addEventListener("click", (event) => {
  const link = (event.target as Element).closest?.("a");
  if (!link || link.origin !== window.location.origin || event.defaultPrevented
    || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
    || link.hasAttribute("download")
    || (link.target && link.target !== "_self") || link.hash) {
    return;
  }
  event.preventDefault();
  window.history.pushState({}, "", scopedPath(link.pathname));
  void show();
});

window.addEventListener("popstate", (event) =>
  void show(window.location.pathname, !event.isTrusted));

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
