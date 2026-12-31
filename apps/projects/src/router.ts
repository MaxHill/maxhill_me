import UniversalRouter from "universal-router";
import { html, render, type TemplateResult } from "lit-html";
import { authClient } from "./auth";
import { page, pathKey } from "./parts/page";
import { tenantData } from "./db";
import { TenantControls } from "../../shared/tenant-ui";
import { MTaskAdd } from "./parts/m-task-add";
import { MWorkspaceNav } from "./parts/m-workspace-nav";
import { MSearchPage } from "./pages/m-search-page";
import {
  contentPath,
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
  { path: "/projects/:key/:view(fragments|details)?", action: (context) => {
    document.title = "Project · Projects";
    return html`<m-projects-page
      project-key=${String(context["params"]["key"])}
      view=${context["params"]["view"] ?? "tasks"}></m-projects-page>`;
  } },
  { path: "/search", action: () => {
    document.title = "Search · Projects";
    return html`<m-search-page></m-search-page>`;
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
MSearchPage.define();
const tenantUI = new TenantControls({
  auth: authClient,
  data: tenantData,
  issuer: import.meta.env.VITE_AUTH_URL || "http://localhost:3002",
});
let routeVersion = 0;
let previousScope = "";
let previousPath = "";
let previousList = "";
const desktop = matchMedia("(min-width: 56rem)");
const app = document.getElementById("app")!;
installScopedLinks(app);

/** Render the admitted workspace and detail view only while its route and account stay current. */
async function show(pathname = window.location.pathname,
  scrollToTop = true): Promise<TemplateResult> {
  const version = ++routeVersion;
  const prepared = await tenantUI.prepare(pathname);
  if (!prepared.isCurrent()) { return html``; }
  const path = prepared.path;
  const item = path?.match(/^\/(tasks|fragments)\/([^/]+)$/);
  const requested = new URLSearchParams(location.search).get("from") ?? "";
  const origin = (
    /^(?:\/|\/fragments|\/search|\/projects\/[^/?#]+(?:\/fragments)?)$/.test(requested) ||
    /^\/(?:tasks|fragments)\/[^/?#]+$/.test(requested)
  ) ? requested : "";
  const fromItem = /^\/(tasks|fragments)\/([^/]+)$/.exec(origin);
  const list = item ? (fromItem ? (fromItem[1] === "tasks" ? "/" : "/fragments") : origin) ||
    (item[1] === "tasks" ? "/" : "/fragments") : path;
  const template = list === null ? html`` : (await router.resolve({ pathname: list })) ?? html``;
  if (version !== routeVersion || !prepared.isCurrent()) {
    return html``;
  }
  const scope = tenantInPath(pathname) ?? "local";
  if (scope !== previousScope) {
    render(html``, app);
  }
  previousScope = scope;
  const projectKey = pathKey(list?.match(/^\/projects\/([^/]+)/)?.[1] ?? "");
  const itemKey = pathKey(item?.[2] ?? "");
  const fragment = item ? item[1] === "fragments" : list?.endsWith("/fragments");
  document.querySelector<HTMLButtonElement>(".toolbar-add")!.hidden = path === null;
  document.querySelector<HTMLAnchorElement>(".app-home")!.href = scopedPath("/");
  document.querySelector<HTMLAnchorElement>(".search-link")!.href = scopedPath("/search");
  render(html`${prepared.controls}${path === null ? html`` : html`
    <m-workspace-nav path=${list} project-key=${projectKey}></m-workspace-nav>
    <div class="workspace-content" ?data-inspecting=${!!item}>
      <div class="workspace-list">${template}</div>
      ${item ? html`<section class="workspace-detail"
        aria-label=${fragment ? "Fragment details" : "Task details"}>
        ${fragment ? html`<m-fragments-page fragment-key=${itemKey}
          return-path=${origin}></m-fragments-page>` : html`<m-task-page task-key=${itemKey}
          return-path=${origin}></m-task-page>`}
      </section>` : ""}
    </div>
    <m-task-add project-key=${projectKey} kind=${fragment ? "fragment" : "task"}></m-task-add>
    <div class="workspace-notice" role="status"></div>`}`,
  app);
  const selected = item ? contentPath(pathname) : "";
  app.dataset["selectedPath"] = selected;
  if (previousPath && previousPath !== pathname) {
    const notice = app.querySelector<HTMLElement>(".workspace-notice:not(:has(button))");
    if (notice) { render(html``, notice); }
    if (scrollToTop && (!desktop.matches || list !== previousList)) { window.scrollTo(0, 0); }
    // Wait for rendered headings, but never steal focus after a newer route or auth change.
    requestAnimationFrame(() => {
      if (version === routeVersion && prepared.isCurrent()) {
        const target = item ? app.querySelector<HTMLElement>(".workspace-detail h1")
          : app.querySelector<HTMLElement>(".workspace-list h1");
        target?.focus({ preventScroll: true });
      }
    });
  }
  previousPath = pathname;
  previousList = list ?? "";
  return template;
}

const markSelected = () => {
  const listVisible = desktop.matches || !app.querySelector(".workspace-detail");
  app.querySelector<MTaskAdd>("m-task-add")?.attachTo(listVisible
    ? app.querySelector<HTMLElement>(".workspace-list .inline-capture") : null);
  for (const link of app.querySelectorAll<HTMLAnchorElement>(".workspace-list a[data-item]")) {
    const selected = contentPath(link.pathname) === app.dataset["selectedPath"];
    if (selected) { link.setAttribute("aria-current", "true"); }
    else { link.removeAttribute("aria-current"); }
  }
};
desktop.addEventListener("change", markSelected);
new MutationObserver(markSelected).observe(app, { childList: true, subtree: true,
  attributes: true, attributeFilter: ["data-selected-path", "href"] });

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
  window.history.pushState({}, "", scopedPath(link.pathname) + link.search);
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
