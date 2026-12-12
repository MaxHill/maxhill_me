import UniversalRouter from "universal-router";
import { html, render, type TemplateResult } from "lit-html";
import { authClient } from "./auth";
import { page } from "./parts/page";

const router = new UniversalRouter<TemplateResult>([
  {
    path: "/callback",
    action: async () => {
      try {
        await authClient.handleCallback();
      } catch (error) {
        console.error("Sign-in failed", error);
      }
      window.history.replaceState({}, "", "/");
      return show("/");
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

async function show(pathname = window.location.pathname): Promise<TemplateResult> {
  const template = (await router.resolve({ pathname })) ?? html``;
  render(template, document.getElementById("app")!);
  return template;
}

// Same-origin links navigate without reloading the page.
document.addEventListener("click", (event) => {
  const link = (event.target as Element).closest?.("a");
  if (!link || link.origin !== window.location.origin || event.metaKey || event.ctrlKey) {
    return;
  }
  event.preventDefault();
  window.history.pushState({}, "", link.pathname);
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
