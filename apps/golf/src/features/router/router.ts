import UniversalRouter, { type RouteContext } from "universal-router";
import "../pratice-games/lag-putting/m-lag-putting-scorecard-page";
import "../pratice-games/lag-putting/m-lag-putting-rules-page";
import "../landing/m-landing-page";
import { html, nothing, render, type TemplateResult } from "lit-html";
import { authClient } from "../auth/auth-client";
import { tenantData } from "../../db";
import { TenantControls } from "../../../../shared/tenant-ui";
import {
  installScopedLinks,
  scopedPath,
  takeReturnPath,
  tenantInPath,
} from "../../../../shared/tenant-data";
import { baseLayout, baseLayoutStyleSheet } from "../shared/templates/base-layout";

type RouteResult = TemplateResult;

document.adoptedStyleSheets = [...document.adoptedStyleSheets, baseLayoutStyleSheet];

const destinations = [
  { href: "/", label: "Home", icon: "m3 10 9-7 9 7M5 9v12h14V9M10 21v-6h4v6" },
  { href: "/rounds", label: "Rounds", icon: "M5 21h14M8 21V3l12 4-12 4" },
  { href: "/bag", label: "Bag", icon: "M6 8h12l2 13H4L6 8ZM9 8V6a3 3 0 0 1 6 0v2" },
  {
    href: "/lag-putting",
    label: "Lag putting",
    icon: "M12 5v10m-5-8 5-2 5 2M8 12c-4 1-5 4-1 6 3 2 9 2 12-1 2-2 0-4-3-5",
  },
];

const routes = [
  {
    path: "/callback",
    action: async () => {
      try {
        await authClient.handleCallback();
      } catch (error) {
        console.error("Auth callback failed:", error);
      }
      const path = takeReturnPath();
      window.history.replaceState({}, "", path);
      void resolve();
      return html``;
    },
  },
  {
    path: "",
    action: () => {
      document.title = "Max Hill";
      return html` <m-landing-page></m-landing-page> `;
    },
  },
  {
    path: "/lag-putting",
    action: () => {
      document.title = "Lagputt";
      return html` <m-lag-putting-listing-page></m-lag-putting-listing-page> `;
    },
  },
  {
    path: "/lag-putting/regler",
    action: () => {
      document.title = "Lag Putting - Rules";
      return html` <m-lag-putting-rules-page></m-lag-putting-rules-page> `;
    },
  },
  {
    path: "/lag-putting/:key",
    action: (context: RouteContext) => {
      document.title = "Lag putting game";
      return html`
        <m-lag-putting-scorecard-page
          game-key="${context["params"].key}"
        ></m-lag-putting-scorecard-page>
      `;
    },
  },
  {
    path: "/rounds",
    action: () => {
      document.title = "Rounds";
      return html` <m-rounds-listing-page></m-rounds-listing-page> `;
    },
  },
  {
    path: "/rounds/:key",
    action: (context: RouteContext) => {
      document.title = "Round";
      return html`
        <m-round-scorecard-page round-key="${context["params"].key}"></m-round-scorecard-page>
      `;
    },
  },
  {
    path: "/bag",
    action: () => {
      document.title = "Golf Bag Tracker";
      return html` <m-bag-list-page></m-bag-list-page> `;
    },
  },
  {
    path: "/bag/add",
    action: () => {
      document.title = "Add Club - Golf Bag Tracker";
      return html` <m-bag-add-page></m-bag-add-page> `;
    },
  },
  {
    path: "/bag/edit/:key",
    action: (context: RouteContext) => {
      document.title = `Edit Club - Golf Bag Tracker`;
      return html` <m-bag-edit-page club-key=${context["params"].key}></m-bag-edit-page> `;
    },
  },
  {
    path: "/bag/club/add",
    action: () => {
      document.title = "Add Club - Golf Bag Tracker";
      return baseLayout({
        submenu: html`<a href="/bag" aria-label="Go back to bag page">← Back to Bag</a>`,
        content: html`
          <div class="stack" data-gap="4" data-padding="i-body">
            <m-club-form></m-club-form>
          </div>
        `,
      });
    },
  },
  {
    path: "/bag/club/:key/edit",
    action: (context: RouteContext) => {
      document.title = `Edit Club - Golf Bag Tracker`;
      return baseLayout({
        submenu: html`<a href="/bag" aria-label="Go back to bag page">← Back to Bag</a>`,
        content: html`
          <div class="stack" data-gap="4" data-padding="i-body">
            <m-club-form club-key="${context["params"].key}"></m-club-form>
          </div>
        `,
      });
    },
  },
  {
    // Keep old links working, but create shot types from the Bag list dialog.
    path: "/bag/shot-type/add",
    action: () => {
      document.title = "Golf Bag Tracker";
      window.history.replaceState({}, "", "/bag");
      return html`<m-bag-list-page></m-bag-list-page>`;
    },
  },
  {
    path: "/bag/shot-type/edit/:key",
    action: (context: RouteContext) => {
      document.title = "Edit Shot Type - Golf Bag Tracker";
      return baseLayout({
        submenu: html`<a href="/bag" aria-label="Go back to bag page">← Back to Bag</a>`,
        content: html`
          <div
            class="stack"
            data-gap="4"
            data-padding="i-body"
            style="max-width: var(--size-content-3);"
          >
            <m-shot-type-form shot-type-key="${context["params"].key}"></m-shot-type-form>
          </div>
        `,
      });
    },
  },
  {
    path: "/404",
    action: () => {
      document.title = "404 Not Found - Golf Bag Tracker";
      return baseLayout({
        submenu: html`<a href="/" aria-label="Go back to home page">← Back to Home</a>`,
        content: html`
          <div class="stack" data-gap="4" data-padding="i-body">
            <h1>404 - Page Not Found</h1>
            <p>The page you're looking for doesn't exist.</p>
          </div>
        `,
      });
    },
  },
];

const router = new UniversalRouter<RouteResult>(routes);
const tenantUI = new TenantControls({
  auth: authClient,
  data: tenantData,
  issuer: import.meta.env.VITE_AUTH_URL || "http://localhost:3002",
});
let routeVersion = 0;
let previousScope = "";
installScopedLinks(document.getElementById("app")!);

/** Render a current route and account preparation, remounting data-bound pages on scope changes. */
async function resolve(path?: string) {
  const version = ++routeVersion;
  const pathname = path || window.location.pathname;
  const prepared = await tenantUI.prepare(pathname);
  if (!prepared.isCurrent()) { return; }
  const template =
    prepared.path === null ? html`` : await router.resolve({ pathname: prepared.path });
  if (version !== routeVersion || !prepared.isCurrent()) {
    return;
  }
  const app = document.getElementById("app");
  if (!app) {
    return;
  }
  const scope = tenantInPath(pathname) ?? "local";
  if (scope !== previousScope) {
    render(html``, app);
  }
  previousScope = scope;
  document.querySelector<HTMLAnchorElement>(".app-home")?.setAttribute("href", scopedPath("/"));
  const page = prepared.path;
  render(html`
    ${page === null || page === "/callback" ? nothing : html`
      <nav class="app-navigation" aria-label="Golf sections">
        <div class="app-navigation-tabs">
          ${destinations.map(({ href, label, icon }) => html`
            <a href=${scopedPath(href)} aria-current=${page === href || page === `${href}/`
              ? "page" : page.startsWith(`${href}/`) ? "location" : nothing}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d=${icon}></path></svg>
              ${label}
            </a>`)}
        </div>
      </nav>`}
    ${prepared.controls}${template}
  `, app);
}

document.addEventListener("click", (e) => {
  // Use composedPath() to cross shadow DOM boundaries
  const path = e.composedPath() as HTMLElement[];
  const elementWithHref = path.find(
    (el) => el instanceof HTMLElement && el.hasAttribute?.("href"),
  ) as HTMLElement | undefined;

  if (!elementWithHref) {
    return;
  }

  // Get href from attribute (works for custom elements) or property (works for <a>)
  const href =
    elementWithHref.getAttribute("href") || (elementWithHref as HTMLAnchorElement).href;

  if (!href) {
    return;
  }

  if (
    elementWithHref instanceof HTMLAnchorElement &&
    elementWithHref.origin === window.location.origin
  ) {
    const navigation = elementWithHref.closest(".app-navigation");
    if (navigation && (
      e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey
    )) {
      return;
    }
    e.preventDefault();
    const url = new URL(elementWithHref.href);
    const destination = scopedPath(url.pathname);
    window.history.pushState({}, "", destination);
    if (navigation) { window.scrollTo(0, 0); }
    void resolve(destination);
    return;
  }

  if (!(elementWithHref instanceof HTMLAnchorElement)) {
    if (!href.startsWith("http") || href.startsWith(window.location.origin)) {
      e.preventDefault();
      const pathname = href.startsWith("http") ? new URL(href).pathname : href;
      const destination = scopedPath(pathname);
      window.history.pushState({}, "", destination);
      void resolve(destination);
    }
  }
});

window.addEventListener("popstate", () => {
  resolve(window.location.pathname);
});

// Signing in or out replaces the DB connection. Remount the current page so
// it opens the new one, after every auth listener (including the DB reset)
// has run. The callback route renders its own page after sign-in.
authClient.onAuthChange(() => {
  queueMicrotask(() => {
    const app = document.getElementById("app");
    if (!app || window.location.pathname === "/callback") {
      return;
    }
    render(html``, app);
    void resolve();
  });
});

resolve();
