import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { newDatabase } from "@maxhill/syncdb";
import { authClient } from "../../auth/auth-client";

class FakeCSSStyleSheet {
  replaceSync() {}
}

const dbReady = Promise.withResolvers<unknown>();
const lifecycleListeners: Array<(auth: { status: "guest"; userID: null; authenticated: false }) => void> = [];

vi.mock("../../../application-lifecycle", () => ({
  get_DB: vi["fn"](() => dbReady.promise),
  getLifecycleAuthSnapshot: vi["fn"](() => ({
    status: "guest",
    userID: null,
    authenticated: false,
  })),
  onLifecycleAuthSnapshot: vi["fn"]((listener) => {
    lifecycleListeners.push(listener);
    return () => {};
  }),
  startAuthLogin: vi["fn"](),
}));

vi.mock("../../auth/auth-client", () => ({
  authClient: {
    onAuthChange: vi["fn"](() => () => {}),
    getToken: vi["fn"](async () => null),
    authorize: vi["fn"](),
  },
}));

vi.mock("../../../styles/global-styles", () => ({
  globalStyleSheet: new FakeCSSStyleSheet(),
}));

vi.mock("@maxhill/components/m-fit-text", () => ({}));

beforeAll(() => {
  Object.assign(globalThis, {
    CSSStyleSheet: FakeCSSStyleSheet,
  });

  Object.defineProperty(Document.prototype, "adoptedStyleSheets", {
    configurable: true,
    writable: true,
    value: [],
  });

  Object.defineProperty(ShadowRoot.prototype, "adoptedStyleSheets", {
    configurable: true,
    writable: true,
    value: [],
  });
});

afterEach(() => {
  document.body.replaceChildren();
  lifecycleListeners.length = 0;
});

describe("m-landing-page", () => {
  it("renders the hero before async settings work completes", async () => {
    await import("./index");

    const el = document.createElement("m-landing-page");
    document.body.appendChild(el);

    expect(el.shadowRoot?.textContent).toContain("Train with intent");
  });

  it("initializes signed-out settings and persists banner dismissal/reset", async () => {
    const database = await newDatabase(`landing-${crypto.randomUUID()}`)
      .addTable("user_settings", {})
      .build()
      .open();
    try {
      await import("./index");
      const element = document.createElement("m-landing-page");
      document.body.appendChild(element);
      dbReady.resolve(database);
      await expect
        .poll(() => element.shadowRoot?.textContent)
        .toContain("Sign in to sync");
      const dismiss = [...element.shadowRoot!.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "Dismiss",
      );
      dismiss!.click();
      await expect
        .poll(
          async () =>
            (await database.table("user_settings").get("banner_dismissed"))
              ?.value,
        )
        .toBe(true);
      expect(element.shadowRoot?.textContent).not.toContain("Sign in to sync");
      lifecycleListeners.at(-1)!({
        status: "guest",
        userID: null,
        authenticated: false,
      });
      await expect
        .poll(async () =>
          database.table("user_settings").get("banner_dismissed"),
        )
        .toBeUndefined();
      expect(element.shadowRoot?.textContent).toContain("Sign in to sync");
    } finally {
      await database.close();
    }
  });
});
